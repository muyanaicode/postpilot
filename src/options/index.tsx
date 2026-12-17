import "~postpilot/i18n";
import "~style.css";
import { HeroUIProvider } from "@heroui/react";
import Workspace from "./Workspace";

export default function Options() {
  return (
    <HeroUIProvider>
      <Workspace />
    </HeroUIProvider>
  );
}
