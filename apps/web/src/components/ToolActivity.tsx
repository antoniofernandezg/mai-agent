import { Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";

/**
 * "Checking your fleet…" style badge shown while a tool runs. Unknown tool
 * names fall back to a generic label, so a new server-side tool never renders
 * as a raw key.
 */
export function ToolActivity({ toolName }: { toolName: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 pl-9">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-050 px-3 py-1 text-xs font-medium text-teal-700">
        <Wrench className="h-3 w-3" />
        {t(`mai.tools.${toolName}`, t("mai.thinking"))}
      </span>
    </div>
  );
}
