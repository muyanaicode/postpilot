import { Webhook } from "lucide-react";
import { PLATFORM_LOGOS } from "~postpilot/platform-logos";

export default function PlatformLogo({ id, name }: { id: string; name: string }) {
  const source = PLATFORM_LOGOS[id];
  return (
    <span className="pp-channel-icon" aria-hidden="true">
      {source ? (
        <img src={source} alt="" width={28} height={28} loading="lazy" decoding="async" />
      ) : id === "DYNAMIC_WEBHOOK" ? (
        <Webhook size={22} />
      ) : (
        name.slice(0, 2)
      )}
    </span>
  );
}
