import { createContext, lazy, Suspense, useContext, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Modal } from "../components";
import { t } from "../i18n";
import type { Library } from "../types";
import type { ComponentReference } from "./componentReferences";

const ComponentFacts = lazy(() => import("./GameComponentFacts"));
type Request = ComponentReference & { library?: Library };
const OpenDetails = createContext<((value: Request) => void) | null>(null);

// Keep the game editor and its scroll position mounted while inspecting a file.
// The library and project descriptions load only after an explicit click.
export function GameComponentScope({ children, game, library, active }: {
  children: ReactNode; game: string; library?: Library; active: boolean;
}) {
  const [request, inspect] = useState<Request | null>(null);
  const close = () => inspect(null);
  return <OpenDetails.Provider value={inspect}>
    {children}
    {active && request && (
      <Modal title="组件详情" className="game-component-info" onClose={close} dismissOnBackdrop
        footer={<button type="button" onClick={close}>{t("返回游戏参数")}</button>}>
        <Suspense fallback={<p>{t("正在读取组件…")}</p>}>
          <ComponentFacts game={game} reference={request} library={request.library || library} />
        </Suspense>
      </Modal>
    )}
  </OpenDetails.Provider>;
}

export function ComponentLink({ children, ...reference }: Request & {children?: ReactNode}) {
  const inspect = useContext(OpenDetails);
  if (!inspect) return children || null;
  const label = t("查看 {0} 的组件说明", [reference.name]);
  return <button type="button" className="game-component-link" aria-label={label} title={label}
    onClick={() => inspect(reference)}>
    {children && <span>{children}</span>}
    <ArrowUpRight size={13} aria-hidden="true"/>
  </button>;
}
