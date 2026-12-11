import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useTheme } from "@/hooks/useTheme";

function Toaster(props: ToasterProps) {
  const { theme } = useTheme();
  return (
    <Sonner
      theme={theme}
      // Bottom-center on desktop, top on mobile (thumb zone).
      // Tailwind v4 important modifier is a SUFFIX; sonner puts className on the
      // toaster element itself, so these target it directly (no descendant selector).
      position="bottom-center"
      className="max-sm:top-4! max-sm:bottom-auto!"
      mobileOffset="16px"
      duration={4000}
      richColors
      toastOptions={{
        style: { borderRadius: "12px" },
      }}
      {...props}
    />
  );
}

export { Toaster };
