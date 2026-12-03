import { useState } from "react";
import type { FormEvent } from "react";
import { Search, PackageCheck } from "lucide-react";
import { lookupParcel, type ParcelLookupResult } from "../services/integration";

export function ParcelLookupPanel({ enabled }: { enabled: boolean }) {
  const [code, setCode] = useState("");
  const [result, setResult] = useState<ParcelLookupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled) return;
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      setResult(await lookupParcel(code));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر إكمال البحث.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="parcel-lookup" aria-labelledby="parcel-lookup-title">
      <div className="parcel-lookup-heading">
        <span className="parcel-icon"><PackageCheck size={18} /></span>
        <div>
          <h2 id="parcel-lookup-title">بحث عن طرد</h2>
          <p>{enabled ? "قراءة عند الطلب بكود الطرد فقط؛ لا يتم تنفيذ أي تعديل." : "البحث غير مفعّل حتى التحقق من اتصال الخلفية والتفويض؛ لن يُرسل أي طلب."}</p>
        </div>
      </div>
      <form className="parcel-search-form" onSubmit={(event) => void submit(event)}>
        <label className="sr-only" htmlFor="parcel-code">كود الطرد أو الباركود</label>
        <input
          id="parcel-code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          maxLength={100}
          autoComplete="off"
          placeholder="أدخل كود الطرد أو الباركود"
          disabled={!enabled || busy}
        />
        <button type="submit" disabled={!enabled || busy || !code.trim()}>
          <Search size={15} /> {busy ? "جارٍ البحث…" : "ابحث"}
        </button>
      </form>
      {error && <p className="parcel-error" role="alert">{error}</p>}
      {result && (
        <div className="parcel-result" role="status" aria-live="polite">
          <div className="parcel-result-title">
            <strong>الطرد {result.parcelCode}</strong>
            <span>{result.status}</span>
          </div>
          {result.observedAt && <small>وقت القراءة: <time dateTime={result.observedAt}>{new Date(result.observedAt).toLocaleString("ar-LY")}</time></small>}
          {result.fields && Object.keys(result.fields).length > 0 && (
            <dl>{Object.entries(result.fields).map(([key, value]) => (
              <div key={key}><dt>{key}</dt><dd>{String(value ?? "—")}</dd></div>
            ))}</dl>
          )}
        </div>
      )}
    </section>
  );
}
