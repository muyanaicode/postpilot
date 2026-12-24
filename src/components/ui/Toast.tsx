import { Toaster, toast } from "sonner";

export { toast };

export function AppToaster({ theme }: { theme: string }) {
  const resolvedTheme = theme === "dark" || theme === "light" ? theme : "system";
  return (
    <Toaster
      position="bottom-right"
      theme={resolvedTheme}
      closeButton
      duration={5000}
      toastOptions={{
        style: {
          fontSize: "13px",
        },
      }}
    />
  );
}

export function notifyUndo(
  message: string,
  undoLabel: string,
  onUndo: () => void,
  description?: string,
): string | number {
  return toast(message, {
    description,
    duration: 6000,
    action: {
      label: undoLabel,
      onClick: () => onUndo(),
    },
  });
}
