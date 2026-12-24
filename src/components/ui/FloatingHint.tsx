import {
  FloatingPortal,
  autoUpdate,
  flip,
  offset,
  safePolygon,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { useState } from "react";

export function FloatingHint({
  triggerLabel,
  triggerText,
  tone = "warn",
  title,
  items,
  actionLabel,
  onAction,
}: {
  triggerLabel: string;
  triggerText: string;
  tone?: "error" | "warn" | "info";
  title: string;
  items: string[];
  actionLabel?: string;
  onAction?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: "top",
    middleware: [offset(8), flip({ padding: 10 }), shift({ padding: 10 })],
    whileElementsMounted: autoUpdate,
  });

  const hover = useHover(context, { move: false, handleClose: safePolygon() });
  const focus = useFocus(context);
  const click = useClick(context);
  const dismiss = useDismiss(context);
  const role = useRole(context, { role: "dialog" });
  const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, click, dismiss, role]);

  return (
    <>
      <button
        type="button"
        ref={refs.setReference}
        className={`pp-floating-trigger is-${tone}`}
        aria-label={triggerLabel}
        aria-expanded={open}
        {...getReferenceProps()}>
        {triggerText}
      </button>
      {open && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            style={floatingStyles}
            className="pp-floating-popover"
            data-floating-hint={tone}
            {...getFloatingProps()}>
            <strong>{title}</strong>
            <ul>
              {items.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
            {actionLabel && onAction && (
              <div className="pp-floating-popover-actions">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onAction();
                  }}>
                  {actionLabel}
                </button>
              </div>
            )}
          </div>
        </FloatingPortal>
      )}
    </>
  );
}
