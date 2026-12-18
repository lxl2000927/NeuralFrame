import { useMemo } from "react";
import { t } from "../i18n";
import type { Library } from "../types";
import { componentSpec } from "./componentSpecs";
import { matchingBuilds, type ComponentReference } from "./componentReferences";
import { useEngineLibrary } from "./EngineVersion";
import { groupLibrary, versionLabel, versionProjectEvidence, versionSources } from "./libraryCatalog";
import { Facts } from "./TechnicalFacts";
import { CopyChip } from "./CopyChip";

export default function GameComponentFacts({ game, reference, library }: {
  game: string; reference: ComponentReference; library?: Library;
}) {
  // No game path here: loading reference data must not rescan the inventory.
  const { component, name, sha256, version, source, provider } = reference;
  const read = useEngineLibrary(!library && !!sha256, 0);
  const catalog = library || read.data;
  const spec = componentSpec(component);
  const matches = useMemo(() => {
    if (!catalog || !sha256) return [];
    const groups = groupLibrary(catalog, catalog.updates?.candidates || []);
    return matchingBuilds(groups.find(group => group.component === component)?.versions || [], sha256);
  }, [catalog, component, sha256]);
  const matched = matches.length === 1 ? matches[0] : null;
  const evidence = matched && versionProjectEvidence(matched);
  const matchLabel = !sha256 ? t("未取得文件指纹") : !catalog ? t(read.error ? "无法读取组件目录" : "正在读取组件…")
    : matched ? versionLabel(matched)
    : matches.length ? t("同一文件对应 {0} 个版本", [matches.length]) : t("未匹配到目录构建");
  return <>
    <h3>{t(catalog?.definitions[component]?.name || (provider ? name : spec?.role || name))}</h3>
    {spec && <p>{t(spec.purpose)}</p>}
    <Facts rows={[
      ["游戏", game],
      [provider ? "组件名称" : "当前文件", name, true],
      ["磁盘版本", version, true],
      ["来源与归属", source && t(source), true],
      ["文件 SHA-256", sha256 && <span className="game-file-digest">
        <code data-copyable>{sha256.slice(0, 32)}<wbr/>{sha256.slice(32)}</code>
        <CopyChip value={sha256} label="复制文件指纹"/>
      </span>],
      ["指纹匹配版本", matchLabel, !!matched, matched ? "accent" : "muted"],
      ["匹配版本来源", matched && versionSources(matched).map(value => t(value)).join(" / "), true],
      ["接口与输入", spec && t(spec.input)],
      ["配套依赖与适用路线", spec && t(spec.dependencies)],
      ["适用范围", spec && t(spec.scope)],
      ["支持范围与测试记录", evidence && (evidence.checkedAt || evidence.records.length || evidence.sources.length)
        ? t(evidence.summary) : undefined],
    ]}/>
    {read.error && <p className="error">{read.error} <button onClick={read.retry}>{t("重试")}</button></p>}
  </>;
}
