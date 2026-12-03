import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_BODY_BYTES = 8_192;
const parcelCode = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= 100 && !/[\u0000-\u001f\u007f]/u.test(value);

type Action = "integration.status" | "parcel.lookup";
const routes: Record<Action, { path: string; method: "GET" | "POST"; permission: string[] }> = {
  "integration.status": { path: "/health", method: "GET", permission: ["integrations.read", "execution.run"] },
  "parcel.lookup": { path: "/internal/v1/parcel/lookup", method: "POST", permission: ["integrations.read", "execution.run"] }
};

class BodyTooLargeError extends Error {}

function allowedOrigins(): Set<string> {
  const configured = (Deno.env.get("ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return new Set(["https://aahhhjk99-pixel.github.io", ...configured]);
}

function response(request: Request, body: unknown, status = 200): Response {
  const origin = request.headers.get("Origin");
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Pragma": "no-cache", "Vary": "Origin" });
  if (origin && allowedOrigins().has(origin)) headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info");
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  return new Response(JSON.stringify(body), { status, headers });
}

function env(name: string): string | null {
  const value = Deno.env.get(name)?.trim();
  return value ? value : null;
}

async function readLimitedText(request: Request): Promise<string> {
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) throw new BodyTooLargeError();
  }

  const reader = request.body?.getReader();
  if (!reader) return "";

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      try { await reader.cancel(); } catch { /* The oversized body is rejected either way. */ }
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function authenticatedCaller(jwt: string): Promise<{ userId: string; permissions: Set<string> } | null> {
  const url = env("SUPABASE_URL");
  const anonKey = env("SUPABASE_ANON_KEY");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) throw new Error("auth_configuration_missing");

  const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await authClient.auth.getUser(jwt);
  if (authError || !authData.user) return null;
  const userId = authData.user.id;

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: profile, error: profileError } = await admin.from("app_profiles")
    .select("id,is_active").eq("id", authData.user.id).eq("is_active", true).maybeSingle();
  if (profileError) throw new Error("profile_lookup_failed");
  if (!profile) return null;

  const { data: assignments, error: assignmentsError } = await admin.from("app_user_roles")
    .select("role_id,expires_at").eq("user_id", authData.user.id);
  if (assignmentsError) throw new Error("role_lookup_failed");
  const activeRoleIds = (assignments ?? []).filter((item) => !item.expires_at || Date.parse(item.expires_at) > Date.now()).map((item) => item.role_id);
  if (activeRoleIds.length === 0) return { userId, permissions: new Set() };

  const { data: rolePermissions, error: rolePermissionsError } = await admin.from("app_role_permissions")
    .select("permission_id").in("role_id", activeRoleIds);
  if (rolePermissionsError) throw new Error("permission_lookup_failed");
  const permissionIds = [...new Set((rolePermissions ?? []).map((item) => item.permission_id))];
  if (permissionIds.length === 0) return { userId, permissions: new Set() };

  const { data: permissions, error: permissionsError } = await admin.from("app_permissions")
    .select("permission_key").in("id", permissionIds);
  if (permissionsError) throw new Error("permission_lookup_failed");
  return { userId, permissions: new Set((permissions ?? []).map((item) => item.permission_key)) };
}

function validBody(action: Action, body: Record<string, unknown>): boolean {
  if (action === "integration.status") {
    return Object.keys(body).every((key) => key === "action");
  }
  return action === "parcel.lookup"
    && Object.keys(body).every((key) => key === "action" || key === "parcelCode")
    && parcelCode(body.parcelCode);
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("Origin");
  if (origin && !allowedOrigins().has(origin)) return response(request, { error: "origin_not_allowed" }, 403);
  if (request.method === "OPTIONS") return response(request, { ok: true }, 200);
  if (request.method !== "POST") return response(request, { error: "method_not_allowed" }, 405);

  const authHeader = request.headers.get("Authorization") ?? "";
  const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!bearer) return response(request, { error: "unauthorized" }, 401);

  const bridgeUrl = env("NAWRAS_BRIDGE_URL");
  const bridgeToken = env("NAWRAS_BRIDGE_TOKEN");
  if (!bridgeUrl || !bridgeToken) return response(request, { error: "bridge_not_configured" }, 503);
  let parsedUrl: URL;
  try { parsedUrl = new URL(bridgeUrl); } catch { return response(request, { error: "bridge_not_configured" }, 503); }
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    return response(request, { error: "bridge_not_configured" }, 503);
  }

  let body: Record<string, unknown>;
  try {
    const raw = await readLimitedText(request);
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return response(request, { error: "invalid_request" }, 400);
    body = value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof BodyTooLargeError) return response(request, { error: "request_too_large" }, 413);
    return response(request, { error: "invalid_json" }, 400);
  }

  const action = body.action;
  if (typeof action !== "string" || !Object.hasOwn(routes, action)) return response(request, { error: "operation_not_allowed" }, 400);
  const operation = routes[action as Action];
  if (!validBody(action as Action, body)) return response(request, { error: "invalid_request" }, 400);

  try {
    const caller = await authenticatedCaller(bearer);
    if (!caller) return response(request, { error: "unauthorized" }, 401);
    if (!operation.permission.some((permission) => caller.permissions.has(permission))) {
      return response(request, { error: "forbidden" }, 403);
    }

    const requestId = crypto.randomUUID();
    const payload = { ...body };
    delete payload.action;
    const isRead = operation.method === "GET";
    const upstream = await fetch(new URL(operation.path, parsedUrl), {
      method: operation.method,
      ...(isRead ? {} : {
        headers: {
          "Content-Type": "application/json",
          "x-bridge-token": bridgeToken,
          "x-bridge-actor-id": caller.userId,
          "x-request-id": requestId
        },
        body: JSON.stringify(payload)
      }),
      signal: AbortSignal.timeout(25_000)
    });
    const data = await upstream.json().catch(() => null);
    if (!upstream.ok) return response(request, { error: "bridge_request_failed", status: upstream.status }, upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502);
    if (action === "integration.status") {
      return response(request, {
        ok: true,
        data: {
          integrationEnabled: data?.integrationEnabled === true,
          writesEnabled: data?.writesEnabled === true
        },
        requestId
      });
    }
    return response(request, { ok: true, data, requestId });
  } catch (error) {
    const code = error instanceof Error && error.message === "auth_configuration_missing" ? "auth_not_configured" : "bridge_unavailable";
    return response(request, { error: code }, code === "auth_not_configured" ? 503 : 502);
  }
});
