import { supabase } from "../lib/supabase";

export interface IntegrationStatus {
  mode: "discovery_only" | "read_only";
  target: string;
  executionEnabled: boolean;
  note: string;
}

export interface ParcelLookupResult {
  parcelCode: string;
  status: string;
  observedAt?: string;
  fields?: Record<string, string | number | boolean | null>;
}

const TARGET = "https://backoffice.nawris.algoriza.com";

export function getNawrasIntegrationStatus(): IntegrationStatus {
  return {
    mode: "discovery_only",
    target: TARGET,
    executionEnabled: false,
    note: "جارٍ التحقق من حالة الخلفية والصلاحيات؛ لن يُرسل بحث حتى تأكيد الجاهزية."
  };
}

export async function checkNawrasIntegrationStatus(): Promise<IntegrationStatus> {
  if (!supabase) return unavailableStatus("خدمة الدخول غير مهيأة.");

  const { data, error } = await supabase.functions.invoke("nawras-bridge", {
    body: { action: "integration.status" }
  });
  if (error || !data?.ok) {
    const note = data?.error === "forbidden"
      ? "الحساب غير مخول لفحص حالة التكامل."
      : "تعذر التحقق من الخلفية؛ البحث غير متاح ولن يُرسل أي طلب إلى البوابة.";
    return unavailableStatus(note);
  }

  const status = data?.data?.data ?? data?.data;
  if (status?.integrationEnabled !== true) {
    return unavailableStatus("خدمة القراءة غير مفعّلة في الخلفية؛ لم يُرسل أي طلب إلى بوابة النورس.");
  }

  return {
    mode: "read_only",
    target: TARGET,
    executionEnabled: true,
    note: "القراءة عند الطلب مفعّلة؛ لا توجد عمليات كتابة متاحة."
  };
}

function unavailableStatus(note: string): IntegrationStatus {
  return { mode: "discovery_only", target: TARGET, executionEnabled: false, note };
}

export async function lookupParcel(parcelCode: string): Promise<ParcelLookupResult> {
  const code = parcelCode.trim();
  if (!code || code.length > 100 || /[\u0000-\u001f\u007f]/u.test(code)) {
    throw new Error("تحقق من كود الطرد ثم حاول مرة أخرى.");
  }
  if (!supabase) throw new Error("خدمة الدخول غير مهيأة.");

  const { data, error } = await supabase.functions.invoke("nawras-bridge", {
    body: { action: "parcel.lookup", parcelCode: code }
  });
  if (error) throw new Error("تعذر الوصول إلى وسيط التكامل؛ لم تُنفذ أي كتابة.");
  if (!data?.ok) {
    const message = data?.error === "bridge_not_configured"
      ? "خدمة الجسر غير مهيأة بعد؛ لم يُرسل طلب إلى بوابة النورس."
      : data?.error === "forbidden"
        ? "حسابك غير مخول لقراءة الطرود."
        : "تعذر إكمال البحث؛ لم تُنفذ أي كتابة.";
    throw new Error(message);
  }

  const result = data?.data?.data ?? data?.data;
  if (!result || typeof result.parcelCode !== "string" || typeof result.status !== "string") {
    throw new Error("استجابة البحث غير صالحة؛ لم تُعرض بيانات غير متحقق منها.");
  }
  return result as ParcelLookupResult;
}
