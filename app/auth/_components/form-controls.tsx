// Small presentational building blocks shared by the sign-in and sign-up forms.

interface TextFieldProps {
  id: string;
  label: string;
  type: "email" | "password";
  autoComplete: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  disabled?: boolean;
}

export function TextField({
  id,
  label,
  type,
  autoComplete,
  value,
  onChange,
  error,
  disabled,
}: TextFieldProps) {
  const errorId = `${id}-error`;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-200">
        {label}
      </label>
      <input
        id={id}
        name={id}
        type={type}
        autoComplete={autoComplete}
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={`mt-1.5 block w-full rounded-md border bg-slate-950/60 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none transition focus:ring-2 disabled:opacity-60 ${
          error
            ? "border-rose-500 focus:border-rose-400 focus:ring-rose-500/30"
            : "border-slate-700 focus:border-cyan-400 focus:ring-cyan-400/30"
        }`}
      />
      {error ? (
        <p id={errorId} className="mt-1.5 text-xs text-rose-300">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SubmitButton({
  pending,
  label,
  pendingLabel,
  disabled,
}: {
  pending: boolean;
  label: string;
  pendingLabel: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      aria-busy={pending || undefined}
      className="flex w-full items-center justify-center gap-2 rounded-md bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {pending ? (
        <span
          aria-hidden="true"
          className="h-4 w-4 animate-spin rounded-full border-2 border-slate-950/30 border-t-slate-950"
        />
      ) : null}
      {pending ? pendingLabel : label}
    </button>
  );
}

export function Alert({ tone, children }: { tone: "error" | "info" | "success"; children: React.ReactNode }) {
  const styles = {
    error: "border-rose-500/40 bg-rose-500/10 text-rose-200",
    info: "border-slate-600 bg-slate-800/60 text-slate-200",
    success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
  }[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`rounded-md border px-3 py-2.5 text-sm ${styles}`}
    >
      {children}
    </div>
  );
}
