import type { ReactNode } from "react";
import { type Accept, useDropzone } from "react-dropzone";

export function MediaDropzone({
  onFiles,
  disabled = false,
  accept,
  rejectMessage,
  children,
  className = "pp-media",
  inputAriaLabel,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  accept?: Accept;
  rejectMessage?: string;
  children: (api: { open: () => void; isDragActive: boolean; isDragReject: boolean }) => ReactNode;
  className?: string;
  inputAriaLabel?: string;
}) {
  const { getRootProps, getInputProps, open, isDragActive, isDragReject, fileRejections } = useDropzone({
    disabled,
    multiple: true,
    noClick: true,
    noKeyboard: true,
    accept: accept ?? {
      "image/*": [],
      "video/*": [],
      "audio/*": [],
    },
    onDropAccepted: (accepted) => {
      if (accepted.length > 0) onFiles(accepted);
    },
  });

  const hasRejected = isDragReject || fileRejections.length > 0;

  return (
    <div>
      <div
        {...getRootProps({
          className:
            `${className} pp-dropzone ${isDragActive ? "is-drag-active" : ""} ${hasRejected ? "is-drag-reject" : ""}`.trim(),
        })}
        data-dropzone={isDragActive ? "active" : "idle"}>
        <input
          {...getInputProps({
            "data-field": "media",
            "aria-label": inputAriaLabel,
          })}
        />
        {children({ open, isDragActive, isDragReject })}
      </div>
      {hasRejected && rejectMessage && (
        <p className="pp-dropzone-error" role="alert">
          {rejectMessage}
        </p>
      )}
    </div>
  );
}
