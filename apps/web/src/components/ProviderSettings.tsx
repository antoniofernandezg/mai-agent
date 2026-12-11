import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api, ApiError } from "../lib/api";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

/** Dotted error code -> localized text (never a raw code in the UI). */
function errorKey(code: string): string {
  const short = code.startsWith("mai.") ? code.slice(4) : code;
  return `mai.errors.${short}`;
}

/**
 * Provider configuration: choose a provider, model and (for `custom`) a base
 * URL, then enter a key. The key is sent once, stored encrypted by the API and
 * only ever returned masked. `replay` needs no key and no network.
 */
export function ProviderSettings() {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    provider: "openai",
    model: "",
    baseUrl: "",
    apiKey: "",
    enabled: false,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  const configQuery = useQuery({ queryKey: ["maiConfig"], queryFn: () => api.getMaiConfig() });

  useEffect(() => {
    const d = configQuery.data;
    if (!d || initialized) return;
    setForm({
      provider: d.provider,
      model: d.model ?? "",
      baseUrl: d.baseUrl ?? "",
      apiKey: "",
      enabled: d.enabled,
    });
    setInitialized(true);
  }, [configQuery.data, initialized]);

  const saveMutation = useMutation({
    mutationFn: () =>
      api.updateMaiConfig({
        provider: form.provider,
        model: form.model.trim() || undefined,
        baseUrl: form.provider === "custom" ? form.baseUrl.trim() || undefined : undefined,
        apiKey: form.apiKey.trim() ? form.apiKey.trim() : undefined,
        enabled: form.enabled,
      }),
    onSuccess: async () => {
      setFormError(null);
      setForm((f) => ({ ...f, apiKey: "" }));
      toast.success(t("mai.settings.saved"));
      await configQuery.refetch();
    },
    onError: (e: ApiError) => setFormError(t(errorKey(e.code), t("mai.errors.requestFailed"))),
  });

  const testMutation = useMutation({
    mutationFn: () => api.testMaiConfig(),
    onSuccess: () => toast.success(t("mai.settings.testOk")),
    onError: (e: ApiError) => toast.error(t(errorKey(e.code), t("mai.errors.requestFailed"))),
  });

  const config = configQuery.data;
  // The API owns the provider list; this fallback only covers the first paint.
  const providerIds = config?.providers ? Object.keys(config.providers) : [form.provider];
  const info = config?.providers?.[form.provider];
  const searchHint = info?.webSearch
    ? t("mai.settings.searchNative")
    : config?.searchProvider
      ? t("mai.settings.searchApp", { provider: config.searchProvider })
      : t("mai.settings.searchNone");

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (form.provider === "custom" && !form.baseUrl.trim()) {
      setFormError(t("mai.errors.baseUrlInvalid"));
      return;
    }
    saveMutation.mutate();
  };

  if (configQuery.isLoading) {
    return <p className="text-xs text-muted-foreground">{t("mai.settings.loading")}</p>;
  }
  if (configQuery.isError || !config) {
    return <p className="text-xs text-status-critical-text">{t("mai.errors.requestFailed")}</p>;
  }

  return (
    <form onSubmit={handleSave} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="provider">{t("mai.settings.provider")}</Label>
        <Select
          value={form.provider}
          onValueChange={(v) => setForm({ ...form, provider: v })}
        >
          <SelectTrigger id="provider">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {providerIds.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="model">{t("mai.settings.model")}</Label>
        <Input
          id="model"
          value={form.model}
          onChange={(e) => setForm({ ...form, model: e.target.value })}
          list="model-suggestions"
          placeholder={info?.defaultModel || t("mai.settings.modelPlaceholder")}
        />
        <datalist id="model-suggestions">
          {(info?.modelSuggestions ?? []).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>

      {form.provider === "custom" && (
        <div className="space-y-1.5">
          <Label htmlFor="base-url">{t("mai.settings.baseUrl")}</Label>
          <Input
            id="base-url"
            type="url"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            placeholder={t("mai.settings.baseUrlPlaceholder")}
            required
          />
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="api-key">{t("mai.settings.apiKey")}</Label>
        <Input
          id="api-key"
          type="password"
          value={form.apiKey}
          onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
          placeholder={t("mai.settings.apiKeyPlaceholder")}
          autoComplete="off"
        />
        {config.hasApiKey && !form.apiKey && (
          <p className="text-xs text-muted-foreground">
            {t("mai.settings.apiKeySaved", { masked: config.apiKeyMasked ?? "••••" })}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{searchHint}</p>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={form.enabled}
        aria-label={t("mai.settings.enabled")}
        onClick={() => setForm({ ...form, enabled: !form.enabled })}
        className="flex min-h-9 items-center gap-2"
      >
        <span
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-border transition-colors ${
            form.enabled ? "bg-primary" : "bg-muted"
          }`}
        >
          <span
            className={`absolute h-3.5 w-3.5 rounded-full bg-background shadow transition-transform ${
              form.enabled ? "translate-x-4" : "translate-x-0.5"
            }`}
          />
        </span>
        <span className="text-xs">{t("mai.settings.enabled")}</span>
      </button>

      {formError && (
        <p className="rounded-lg bg-destructive/15 px-2 py-1.5 text-xs text-status-critical-text">
          {formError}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={saveMutation.isPending}>
          {t("mai.settings.save")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => testMutation.mutate()}
          disabled={testMutation.isPending}
        >
          {t("mai.settings.test")}
        </Button>
      </div>
    </form>
  );
}