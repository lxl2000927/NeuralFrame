import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Cpu, Layers3, MonitorCog, Zap } from "lucide-react";
import { t } from "../i18n";
import { motionEnabled } from "../motion";

const sections = [
  {id:"setup", label:"环境", icon:MonitorCog},
  {id:"neural", label:"神经渲染", icon:Cpu},
  {id:"mfg", label:"补帧", icon:Zap},
  {id:"runtime-stack", label:"共享库", icon:Layers3},
] as const;
export type GraphicsSection = typeof sections[number]["id"];
type Anchor = { id: GraphicsSection; node: HTMLElement; top: number; destination: number };

// Store a logical location across keyed game editors. Different games, window
// sizes and languages can put the same controls at very different offsets.
export function GraphicsNavigation({ panelId, memory, ready, route, skipRestore }: {
  panelId: string;
  memory: RefObject<GraphicsSection>;
  ready: boolean;
  route?: string;
  skipRestore: boolean;
}) {
  const [current, setCurrent] = useState<GraphicsSection>(memory.current);
  const [available, setAvailable] = useState<GraphicsSection[]>([]);
  const restored = useRef(false);
  const navigate = useRef<(id: GraphicsSection) => void>(() => {});
  useLayoutEffect(() => {
    // Cached games can mount the navigation before React attaches a later
    // sibling's ref. All DOM nodes already exist in the layout phase.
    const panel = document.getElementById(panelId);
    const content = panel?.querySelector<HTMLElement>(".game-tab-content");
    if (!ready || !panel || !content) return;
    let anchors: Anchor[] = [];
    let selected = memory.current;
    let scrollingTo: GraphicsSection | undefined;
    let alignedTop: number | undefined;
    let frame = 0;
    function choose(id: GraphicsSection) {
      if (selected === id && memory.current === id) return;
      selected = memory.current = id;
      setCurrent(id);
    }
    const read = () => {
      frame = 0;
      if (scrollingTo || !anchors.length || !panel.clientHeight) return;
      const scroll = panel.scrollTop;
      if (alignedTop != null && Math.abs(scroll - alignedTop) < 1) return;
      alignedTop = undefined;
      const atBottom = scroll > 0 && scroll + panel.clientHeight >= panel.scrollHeight - 2;
      const visible = anchors.filter(a => a.top <= scroll + panel.clientHeight * 0.27);
      const last = atBottom ? anchors.at(-1) : visible.at(-1);
      if (!last) return;
      // A and B occupy the same row in wide windows. Prefer the column the
      // user interacted with instead of switching it at every scroll event.
      const preferred = anchors.find(a => a.id === selected && Math.abs(a.top - last.top) < 3);
      choose(preferred?.id || last.id);
    };
    const schedule = () => {
      if (!frame && !scrollingTo) frame = requestAnimationFrame(read);
    };
    const measure = () => {
      const origin = panel.getBoundingClientRect().top - panel.scrollTop;
      const height = panel.clientHeight;
      anchors = sections.flatMap(({id}) => {
        const node = content.querySelector<HTMLElement>(`[data-module="${id}"],[data-graphics-section="${id}"]`);
        if (!node || !node.getClientRects().length) return [];
        const top = id === "setup" ? 0 : node.getBoundingClientRect().top - origin;
        const field = node.querySelector<HTMLElement>(".module-options .module-modes") ||
          node.querySelector<HTMLElement>(".module-fields .module-field, .module-fields [role=radiogroup]");
        const bottom = field?.getBoundingClientRect().bottom;
        // Show the first setting as well as the technical readings above it.
        const destination = bottom && id !== "setup" ? Math.max(top, bottom - origin - height + 26) : top;
        return [{id, node, top, destination}];
      }).sort((a,b) => a.top - b.top);
      const next = anchors.map(a => a.id);
      setAvailable(prev => prev.join() === next.join() ? prev : next);
    };
    const end = () => { scrollingTo = undefined; schedule(); };
    const interact = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = anchors.find(a => a.node.contains(target));
      if (anchor) {
        alignedTop = undefined;
        scrollingTo = undefined;
        choose(anchor.id);
      }
    };
    navigate.current = id => {
      measure();
      const anchor = anchors.find(a => a.id === id);
      if (!anchor) return;
      choose(id);
      anchor.node.tabIndex = -1;
      anchor.node.focus({preventScroll:true});
      const top = alignedTop = Math.min(anchor.destination, panel.scrollHeight - panel.clientHeight);
      const smooth = Math.abs(panel.scrollTop - top) > 1 && motionEnabled();
      scrollingTo = smooth ? id : undefined;
      panel.scrollTo({top, behavior:smooth ? "smooth" : "instant"});
    };
    const reflow = () => {
      if (!panel.clientHeight) return;
      measure();
      if (!anchors.length) return;
      const first = !restored.current;
      restored.current = true;
      // Keep a requested control in view while the layout settles (fonts,
      // telemetry, stacked columns). Manual scrolling releases the alignment.
      if (first || (alignedTop != null && !scrollingTo)) {
        const target = !skipRestore && anchors.find(a => a.id === selected);
        if (!target) choose("setup");
        const top = target ? target.destination : 0;
        alignedTop = Math.min(top, panel.scrollHeight - panel.clientHeight);
        if (Math.abs(panel.scrollTop - alignedTop) >= 1) panel.scrollTo({top:alignedTop, behavior:"instant"});
      }
      schedule();
    };
    reflow();
    const resized = new ResizeObserver(reflow);
    resized.observe(content);
    resized.observe(panel);
    panel.addEventListener("scroll", schedule, {passive:true});
    panel.addEventListener("scrollend", end);
    panel.addEventListener("pointerdown", interact);
    panel.addEventListener("focusin", interact);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      resized.disconnect();
      panel.removeEventListener("scroll", schedule);
      panel.removeEventListener("scrollend", end);
      panel.removeEventListener("pointerdown", interact);
      panel.removeEventListener("focusin", interact);
      navigate.current = () => {};
    };
  }, [panelId, memory, ready, route, skipRestore]);

  return (
    <div className="graphics-nav" role="group" aria-label={t("画质页快速定位")}>
      {sections.map(({id, label, icon: Icon}) => (
        <button type="button" key={id} disabled={!ready || !available.includes(id)}
          aria-current={id === current && available.includes(id) ? "location" : undefined}
          aria-controls={panelId} data-graphics-jump={id} title={t("定位到{0}", [t(label)])} aria-label={t("定位到{0}", [t(label)])}
          onClick={() => navigate.current(id)}>
          <Icon size={13} aria-hidden="true" />
          <span>{t(label)}</span>
        </button>
      ))}
    </div>
  );
}
