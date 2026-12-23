import { t } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Plus, Trash2 } from "lucide-react";
import { getBridge } from "../bridge";
import { useWindowReturn } from "../useWindowReturn";
import { Empty, Loading, Modal, Switch } from "../components";
import { errorText, gamePathKey, size } from "../domain";
import type { AddonPick, AddonRow, MessageFn } from "../types";
import "./Addons.css";

function replacementLabel(active: AddonRow, candidate: AddonRow) {
  if (active.version && active.version !== candidate.version) return active.label + " · " + active.version;
  const parts = active.path.split(/[\\/]/).slice(0, -1);
  const next = candidate.path.split(/[\\/]/).slice(0, -1);
  let count = 1;
  while (count < parts.length && parts.at(-count)?.toLowerCase() === next.at(-count)?.toLowerCase()) count++;
  return [active.label, parts.slice(-count).join("\\")].filter(Boolean).join(" · ");
}

export function Addons({
  message,
  ask,
  active = true,
  refreshToken = 0,
}: {
  message: MessageFn;
  ask?: (title: string, body: string, confirm?: string) => Promise<boolean>;
  active?: boolean;
  refreshToken?: number;
}) {
  const [rows, setRows] = useState<AddonRow[] | null>(null),
    [error, setError] = useState("");
  const [busy, setBusy] = useState(false),
    [pending, setPending] = useState<AddonPick | null>(null);
  const returnRevision = useWindowReturn(active, busy || !!pending);
  const [name, setName] = useState(""),
    [tag, setTag] = useState(""),
    [description, setDescription] = useState(""),
    [saveError, setSaveError] = useState("");
  const locked = useRef(false),
    generation = useRef(0);
  const load = useCallback(async () => {
    const revision = ++generation.current;
    try {
      const entries = await getBridge().addons();
      if (revision === generation.current) {
        setRows(entries);
        setError("");
      }
    } catch (e) {
      if (revision === generation.current) setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    if (active) void load();
    return () => {
      ++generation.current;
    };
  }, [active, load, refreshToken, returnRevision]);
  useEffect(() => {
    if (!active && !busy) setPending(null);
  }, [active, busy]);
  const run = async (fn: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      message(errorText(e), "error");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const activeByFile = useMemo(() => {
    const map = new Map<string, AddonRow>();
    for (const item of rows || []) {
      if (item.active && item.file) {
        map.set(item.file.toLowerCase(), item);
      }
    }
    return map;
  }, [rows]);
  return (
    <div className="page-scroll addons-page">
      <div className="section-toolbar">
        <h2>{t("组件文件")}{rows && <small className="section-count">{rows.length}</small>}</h2>
        <div className="inline-actions">
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const picked = await getBridge().addonPick();
                if (!picked) return;
                if ("error" in picked) throw Error(picked.error);
                setPending(picked);
                setName(picked.suggestedName || "");
                setTag("");
                setDescription("");
                setSaveError("");
              })
            }
          >
            <Plus size={16} />
            {t("添加组件文件…")}
          </button>

        </div>
      </div>
      <p className="muted">
        {t(
          "下列组件使用 .addon 或 .addon64 文件。同名文件一次只能启用一个。",
        )}
      </p>
      <p className="muted">
        {t("下次通过 64 位「原生 DLSS + ReShade」路线安装时，将附带已启用的组件。")}
      </p>
      {error && (
        <p className="error" role="alert">
          {t(error)} <button onClick={() => void load()}>{t("重试")}</button>
        </p>
      )}
      {!rows ? (
        !error && <Loading text={t("读取附加组件…")} skeleton="rows" />
      ) : rows.length ? (
        <>
          <div className="addon-list">
            {rows.map((row, index) => {
              const sameNameActive = !row.active && !row.missing && row.file
                ? activeByFile.get(row.file.toLowerCase())
                : undefined;
              const replacementTarget = sameNameActive && gamePathKey(sameNameActive.path) !== gamePathKey(row.path)
                ? sameNameActive
                : undefined;
              return (
              <article className="addon-entry" key={row.path}>
                <div className="addon-info">
                  <strong>{row.label}</strong>
                  <p className="muted path" title={row.path}>
                    {row.missing ? row.path : <>{row.file} · {row.version || t("无版本信息")} · {size(row.size ?? 0)}</>}
                  </p>
                  {(row.missing || row.replaces || row.warn) && (
                    <div className="addon-meta-tags">
                      {row.missing && <small className="addon-tag error">{t("源文件缺失")}</small>}
                      {row.replaces && <span className="addon-tag">{t("替换同名内置插件")}</span>}
                      {row.warn && <span className="addon-tag">{row.custom ? row.warn : t(row.warn)}</span>}
                    </div>
                  )}
                  {replacementTarget && (
                    <p className="addon-replace-preview" id={`addon-replacement-${index}`}>
                      <ArrowLeftRight size={13} aria-hidden="true" />
                      <span title={replacementTarget.path}>{t("启用后将停用 {0}", [replacementLabel(replacementTarget, row)])}</span>
                    </p>
                  )}
                  {row.caution && <p className="error">{t(row.caution)}</p>}
                  {!!row.notes?.length && (
                    <details className="addon-details">
                      <summary>{t("组件说明与提示")}</summary>
                      <ul>
                        {row.notes.map((note, i) => (
                          <li key={i}>{row.custom ? note : t(note)}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
                <div className="inline-actions">
                  <label className="check-label">
                    <Switch
                      aria-label={t("启用 {0}", [row.label])}
                      aria-describedby={replacementTarget ? `addon-replacement-${index}` : undefined}
                      checked={row.active}
                      disabled={busy || (row.missing && !row.active)}
                      onChange={(on) => {
                        void run(async () => {
                          const result = await getBridge().addonToggle(
                            row.path,
                            on,
                          );
                          if (!result.ok)
                            throw Error(result.message || t("操作未完成"));
                          await load();
                          if (result.replaced)
                            message(
                              t("已替换同名启用项：{0}", [result.replaced]),
                              "info",
                            );
                        });
                      }}
                    />
                    {t("启用")}
                  </label>
                  {row.custom && (
                    <button
                      type="button"
                      className="icon-button danger"
                      aria-label={t("移除 {0}", [row.label])}
                      data-tooltip={t("从列表移除")}
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          if (
                            ask &&
                            !(await ask(
                              t("移除附加组件"),
                              t("从列表中移除“{0}”？不会删除原始文件。", [row.label]),
                              t("移除"),
                            ))
                          )
                            return;
                          if (!(await getBridge().addonRemove(row.path)))
                            throw Error(t("操作未完成"));
                          await load();
                          message(t("已移除"), "ok");
                        })
                      }
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </article>
              );
            })}
          </div>
          <p className="footnote">
            {t(
              "已启用 {0} 个。组件是否真正生效取决于游戏安装路线，请在运行诊断中确认。",
              [rows.filter((row) => row.active && !row.missing).length],
            )}
          </p>
        </>
      ) : (
        <Empty>{t("暂无可选组件文件。可添加 .addon 或 .addon64 文件。")}</Empty>
      )}
      {active && pending && (
        <Modal
          title={t("添加附加组件")}
          closeDisabled={busy}
          onClose={() => {
            if (!busy) setPending(null);
          }}
          footer={
            <>
              <button type="button" disabled={busy} onClick={() => setPending(null)}>
                {t("取消")}
              </button>
              <button
                type="submit"
                form="addon-add-form"
                className="primary"
                disabled={busy || !name.trim()}
              >
                {t("保存")}
              </button>
            </>
          }
        >
          <p className="path" data-copyable title={pending.path}>{pending.path}</p>
          <p className="muted">
            {pending.version || t("无版本信息")} · {size(pending.size)}
          </p>
          <form
            id="addon-add-form"
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !name.trim()) return;
              void run(async () => {
                setSaveError("");
                try {
                  if (
                    !(await getBridge().addonSave({
                      path: pending.path,
                      name: name.trim(),
                      description,
                      tag,
                    }))
                  )
                    throw Error(t("保存失败"));
                  setPending(null);
                  await load();
                  message(t("已添加组件文件"), "ok");
                } catch (err) {
                  setSaveError(errorText(err));
                }
              });
            }}
          >
            <label>
              {t("组件名称")}
              <input
                className="text-field"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </label>
            <label>
              {t("标签（可选）")}
              <input
                className="text-field"
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                disabled={busy}
              />
            </label>
            <label>
              {t("说明（每行一条）")}
              <textarea
                className="text-field"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={4}
                disabled={busy}
              />
            </label>
          </form>
          <p className="muted">
            {t(
              "保存后加入列表，启用状态需要单独选择。移除列表项不会删除原始文件。",
            )}
          </p>
          {saveError && (
            <p className="error" role="alert">
              {t(saveError)}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}
