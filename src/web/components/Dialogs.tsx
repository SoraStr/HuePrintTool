import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { SELECTABLE_PROTOCOLS, formatProtocolLabel } from "../../core/i18n.js";
import type {
  ApiProtocol,
  Locale,
  ProbePreset,
  ProbeSample,
  PromptsBatteryData,
  ReferenceModel,
} from "../../core/types.js";
import { runEnrollStream } from "../api.js";
import type { WebStrings } from "../i18n/webI18n.js";
import type {
  ColorbarPreference,
  DensityPreference,
  LabelsPreference,
  PointCloudMap,
  SavedEndpointSummary,
  ThemePreference,
} from "../types.js";
import { rgb255ToHex, safeCssHex } from "../utils/color.js";
import { ColorDnaStrip } from "./ColorDnaStrip.js";
import { RgbCubeCanvas } from "./RgbCubeCanvas.js";

interface NativeModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  narrow?: boolean;
  dismissible?: boolean;
  closeLabel: string;
  children: React.ReactNode;
}

export const NativeModal: React.FC<NativeModalProps> = ({
  open,
  onClose,
  title,
  narrow = false,
  dismissible = true,
  closeLabel,
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    dialog.setAttribute("closedby", dismissible ? "any" : "closerequest");
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = "";
    }
  }, [open, dismissible]);

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = "";
    }
    onClose();
  };

  // Fallback for browsers without native `closedby="any"` support (per modern-web-guidance `dialog`)
  const isOutside = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className={`app-dialog ${narrow ? "is-narrow" : ""}`.trim()}
      aria-labelledby={titleId}
      onClose={handleClose}
      onPointerDown={(e) => {
        if (!dismissible || "closedBy" in HTMLDialogElement.prototype) return;
        pressedOutsideRef.current = isOutside(e);
      }}
      onPointerUp={(e) => {
        if (!dismissible || "closedBy" in HTMLDialogElement.prototype) return;
        if (pressedOutsideRef.current && isOutside(e)) {
          dialogRef.current?.close();
        }
        pressedOutsideRef.current = false;
      }}
    >
      <div className="dialog-header">
        <h1 id={titleId} className="dialog-title">
          {title}
        </h1>
        <button
          type="button"
          className="ibtn"
          aria-label={closeLabel}
          onClick={() => {
            dialogRef.current?.close();
          }}
        >
          ×
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
};

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  theme: ThemePreference;
  onThemeChange: (next: ThemePreference) => void;
  locale: Locale;
  onLocaleChange: (next: Locale) => void;
  concurrency: number;
  onConcurrencyChange: (next: number) => void;
  labelsPref: LabelsPreference;
  onLabelsPrefChange: (next: LabelsPreference) => void;
  densityPref: DensityPreference;
  onDensityPrefChange: (next: DensityPreference) => void;
  colorbarPref: ColorbarPreference;
  onColorbarPrefChange: (next: ColorbarPreference) => void;
  savedEndpoints: readonly SavedEndpointSummary[];
  endpointStoreDisplayPath?: string;
  endpointOfflineNotice?: string;
  onSetDefaultEndpoint: (id: string) => void;
  onDeleteEndpoint: (id: string) => void;
  strings: WebStrings;
}

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open,
  onClose,
  theme,
  onThemeChange,
  locale,
  onLocaleChange,
  concurrency,
  onConcurrencyChange,
  labelsPref,
  onLabelsPrefChange,
  densityPref,
  onDensityPrefChange,
  colorbarPref,
  onColorbarPrefChange,
  savedEndpoints,
  endpointStoreDisplayPath,
  endpointOfflineNotice,
  onSetDefaultEndpoint,
  onDeleteEndpoint,
  strings,
}) => {
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false
  );

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = (ev: MediaQueryListEvent) => setSystemDark(ev.matches);
    setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const systemSchemeSuffix =
    locale === "zh-CN"
      ? systemDark
        ? "（暗房）"
        : "（样张纸）"
      : systemDark
        ? " (Darkroom)"
        : " (Paper)";

  return (
    <NativeModal
      open={open}
      onClose={onClose}
      title={strings.settingsTitle}
      narrow
      closeLabel={strings.common.close}
    >
      <div className="dlg-sec">
        <div className="dlg-row">
          <div className="lbl">{strings.settings.appearanceLabel}</div>
          <div className="seg" role="group" aria-label={strings.settings.appearanceLabel}>
            {(["system", "dark", "light"] as ThemePreference[]).map((opt) => (
              <button
                key={opt}
                type="button"
                aria-pressed={theme === opt}
                onClick={() => onThemeChange(opt)}
                style={{ padding: "0 10px" }}
              >
                {opt === "system"
                  ? `${strings.settings.appearanceSystem}${systemSchemeSuffix}`
                  : opt === "light"
                    ? strings.settings.appearanceLight
                    : strings.settings.appearanceDark}
              </button>
            ))}
          </div>
        </div>

        <div className="dlg-row">
          <div className="lbl">{strings.settings.languageLabel}</div>
          <div className="seg" role="group" aria-label={strings.settings.languageLabel}>
            <button
              type="button"
              aria-pressed={locale === "zh-CN"}
              onClick={() => onLocaleChange("zh-CN")}
              style={{ padding: "0 12px" }}
            >
              简体中文
            </button>
            <button
              type="button"
              aria-pressed={locale === "en-US"}
              onClick={() => onLocaleChange("en-US")}
              style={{ padding: "0 12px" }}
            >
              English
            </button>
          </div>
        </div>

        <div className="dlg-row">
          <div className="lbl">{locale === "zh-CN" ? "色值标签" : "Hex Labels"}</div>
          <div className="seg" role="group" aria-label="Hex labels">
            <button
              type="button"
              aria-pressed={labelsPref === "hover"}
              onClick={() => onLabelsPrefChange("hover")}
              style={{ padding: "0 10px" }}
            >
              {locale === "zh-CN" ? "悬停显示" : "Hover"}
            </button>
            <button
              type="button"
              aria-pressed={labelsPref === "always"}
              onClick={() => onLabelsPrefChange("always")}
              style={{ padding: "0 10px" }}
            >
              {locale === "zh-CN" ? "始终显示" : "Always"}
            </button>
          </div>
        </div>

        <div className="dlg-row">
          <div className="lbl">{locale === "zh-CN" ? "行距密度" : "Row Density"}</div>
          <div className="seg" role="group" aria-label="Row density">
            <button
              type="button"
              aria-pressed={densityPref === "comfy"}
              onClick={() => onDensityPrefChange("comfy")}
              style={{ padding: "0 10px" }}
            >
              {locale === "zh-CN" ? "舒适" : "Comfy"}
            </button>
            <button
              type="button"
              aria-pressed={densityPref === "compact"}
              onClick={() => onDensityPrefChange("compact")}
              style={{ padding: "0 10px" }}
            >
              {locale === "zh-CN" ? "紧凑" : "Compact"}
            </button>
          </div>
        </div>

        <div className="dlg-row">
          <div className="lbl">{locale === "zh-CN" ? "顶部印刷色条" : "Press Color Bar"}</div>
          <div className="seg" role="group" aria-label="Press color bar">
            <button
              type="button"
              aria-pressed={colorbarPref === "on"}
              onClick={() => onColorbarPrefChange("on")}
              style={{ padding: "0 12px" }}
            >
              {locale === "zh-CN" ? "开" : "On"}
            </button>
            <button
              type="button"
              aria-pressed={colorbarPref === "off"}
              onClick={() => onColorbarPrefChange("off")}
              style={{ padding: "0 12px" }}
            >
              {locale === "zh-CN" ? "关" : "Off"}
            </button>
          </div>
        </div>

        <div className="dlg-row">
          <div className="lbl">
            {strings.settings.concurrencyLabel}
            <small>{strings.settings.concurrencyHint}</small>
          </div>
          <input
            type="number"
            min={1}
            max={12}
            value={concurrency}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) {
                onConcurrencyChange(Math.max(1, Math.min(12, Math.round(v))));
              }
            }}
            className="in mono"
            style={{ width: "78px" }}
          />
        </div>
      </div>

      {/* Offline Saved Endpoints Management */}
      <div className="dlg-sec">
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: "8px",
            marginBottom: "6px",
            flexWrap: "wrap",
          }}
        >
          <strong style={{ fontSize: "13px" }}>{strings.settings.endpointsTitle}</strong>
          {endpointStoreDisplayPath && (
            <span className="mono" style={{ fontSize: "11px", color: "var(--ink-3)" }}>
              {endpointStoreDisplayPath}
            </span>
          )}
        </div>

        {endpointOfflineNotice && (
          <p style={{ margin: "0 0 10px", fontSize: "12px", color: "var(--ink-3)" }}>
            {endpointOfflineNotice}
          </p>
        )}

        {savedEndpoints.length === 0 ? (
          <p className="idle-note" style={{ margin: "6px 0 0" }}>
            {strings.settings.endpointsEmpty}
          </p>
        ) : (
          <div className="endpoint-list">
            {savedEndpoints.map((ep) => (
              <div key={ep.id} className="endpoint-list-item">
                <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "13px" }}>{ep.name}</strong>
                    {ep.isDefault && (
                      <span className="mono" style={{ fontSize: "11px", color: "var(--ink-2)" }}>
                        ◆ {strings.settings.endpointsDefaultBadge}
                      </span>
                    )}
                    <span className="mono" style={{ fontSize: "11px", color: "var(--ink-3)" }}>
                      {formatProtocolLabel(ep.protocol, locale)}
                    </span>
                  </div>
                  <div
                    className="mono"
                    style={{
                      fontSize: "11px",
                      color: "var(--ink-3)",
                      marginTop: "2px",
                      wordBreak: "break-all",
                    }}
                  >
                    {ep.url}
                    {ep.hasKey ? `  ${ep.keyMasked}` : ""}
                    {ep.defaultModel ? `  ${ep.defaultModel}` : ""}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  {!ep.isDefault && (
                    <button
                      type="button"
                      className="btn"
                      style={{ height: "28px", padding: "0 10px", fontSize: "12px" }}
                      onClick={() => onSetDefaultEndpoint(ep.id)}
                    >
                      {strings.settings.endpointsSetDefault}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn danger"
                    style={{ height: "28px", padding: "0 10px", fontSize: "12px" }}
                    onClick={() => onDeleteEndpoint(ep.id)}
                  >
                    {strings.settings.endpointsDelete}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="dlg-sec">
        <div style={{ fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
          {strings.settings.aboutTitle}
        </div>
        <p style={{ margin: 0, fontSize: "12.5px", color: "var(--ink-2)" }}>
          {strings.settings.aboutDesc}
        </p>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "16px" }}>
          <button type="button" className="btn primary" onClick={onClose}>
            {strings.settings.closeBtn}
          </button>
        </div>
      </div>
    </NativeModal>
  );
};

interface LibraryInspectorDialogProps {
  model: ReferenceModel | null;
  loading: boolean;
  onClose: () => void;
  onDeleteCustom: (id: string) => void;
  onVerifyModel?: (id: string) => void;
  prompts: PromptsBatteryData | null;
  locale: Locale;
  theme: ThemePreference;
  strings: WebStrings;
}

export const LibraryInspectorDialog: React.FC<LibraryInspectorDialogProps> = ({
  model,
  loading,
  onClose,
  onDeleteCustom,
  onVerifyModel,
  prompts,
  locale,
  theme,
  strings,
}) => {
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const [cellMode, setCellMode] = useState<"standard" | "stealth">("standard");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const hasStandard = Boolean(model && Object.keys(model.cells).length > 0);
  const hasStealth = Boolean(
    model && model.implicitCells && Object.keys(model.implicitCells).length > 0
  );

  useEffect(() => {
    setSelectedCell(null);
    setConfirmDelete(false);
    if (model) {
      setCellMode(Object.keys(model.cells).length > 0 ? "standard" : "stealth");
    }
  }, [model?.id]);

  const displayCells = useMemo(() => {
    if (!model) return {};
    if (cellMode === "stealth" && model.implicitCells && Object.keys(model.implicitCells).length > 0) {
      return model.implicitCells;
    }
    return Object.keys(model.cells).length > 0
      ? model.cells
      : model.implicitCells ?? {};
  }, [model, cellMode]);

  const pointsByCell = useMemo<PointCloudMap>(() => {
    if (!model) return {};
    const out: PointCloudMap = {};
    const scale = 100 / 255;
    for (const [ck, cell] of Object.entries(displayCells)) {
      out[ck] = cell.rgb.map((rgb) => [
        rgb[0] * scale,
        rgb[1] * scale,
        rgb[2] * scale,
      ]);
    }
    return out;
  }, [model, displayCells]);

  return (
    <NativeModal
      open={Boolean(model) || loading}
      onClose={onClose}
      title={model ? model.id : strings.library.inspectorTitle}
      closeLabel={strings.common.close}
    >
      {loading && !model ? (
        <p className="idle-note" style={{ margin: 0 }}>
          {strings.common.loading}
        </p>
      ) : model ? (
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "12px",
              paddingBottom: "14px",
              borderBottom: "1px solid var(--line-2)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap" }}>
              <span className="sig" aria-hidden="true">
                {model.signatureSwatches.map((hx, idx) => (
                  <i
                    key={`${hx}-${idx}`}
                    style={{ backgroundColor: safeCssHex(hx), width: "16px", height: "26px" }}
                    data-hex={hx}
                    data-tip={model.id}
                  />
                ))}
              </span>
              <span className="mono" style={{ fontSize: "12px", color: "var(--ink-2)" }}>
                {model.vendor}  ◆  {model.family}  ◆  {Object.keys(displayCells).length}{" "}
                {strings.library.cellsUnit}
                {hasStealth ? "  ◇ Stealth" : ""}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              {hasStandard && hasStealth && (
                <div className="seg" role="group" aria-label={strings.library.inspectorProbes}>
                  <button
                    type="button"
                    aria-pressed={cellMode === "standard"}
                    style={{ padding: "0 10px" }}
                    onClick={() => {
                      setCellMode("standard");
                      setSelectedCell(null);
                    }}
                  >
                    {strings.library.inspectorStandardTab} ({Object.keys(model.cells).length})
                  </button>
                  <button
                    type="button"
                    aria-pressed={cellMode === "stealth"}
                    style={{ padding: "0 10px" }}
                    onClick={() => {
                      setCellMode("stealth");
                      setSelectedCell(null);
                    }}
                  >
                    {strings.library.inspectorStealthTab} ({Object.keys(model.implicitCells ?? {}).length})
                  </button>
                </div>
              )}

              {onVerifyModel && (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    const targetId = model.id;
                    onClose();
                    onVerifyModel(targetId);
                  }}
                >
                  {strings.library.inspectorVerifyBtn}
                </button>
              )}

              {model.isCustom &&
                (confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => {
                        setConfirmDelete(false);
                        onDeleteCustom(model.id);
                      }}
                    >
                      {strings.library.inspectorDeleteConfirm}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setConfirmDelete(false)}
                    >
                      {strings.library.inspectorDeleteCancel}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => setConfirmDelete(true)}
                  >
                    {strings.library.inspectorDelete}
                  </button>
                ))}
            </div>
          </div>

          <RgbCubeCanvas
            referencePointsByCell={pointsByCell}
            refLabel={model.id}
            selectedCell={selectedCell}
            onSelectCell={setSelectedCell}
            prompts={prompts}
            locale={locale}
            theme={theme}
            strings={strings}
            compact
          />

          <ColorDnaStrip
            variant="single"
            phase="done"
            title={strings.library.inspectorProbes}
            subtitle=""
            refLabel={model.id}
            referencePointsByCell={pointsByCell}
            selectedCell={selectedCell}
            onSelectCell={setSelectedCell}
            prompts={prompts}
            locale={locale}
            strings={strings}
          />
        </div>
      ) : null}
    </NativeModal>
  );
};

interface EnrollBaselineDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: (model: ReferenceModel) => void;
  savedEndpoints: readonly SavedEndpointSummary[];
  locale: Locale;
  concurrency: number;
  strings: WebStrings;
  onAnnounce: (msg: string) => void;
}

export const EnrollBaselineDialog: React.FC<EnrollBaselineDialogProps> = ({
  open,
  onClose,
  onSaved,
  savedEndpoints,
  locale,
  concurrency,
  strings,
  onAnnounce,
}) => {
  const [selectedEndpointId, setSelectedEndpointId] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState("");
  const [protocol, setProtocol] = useState<ApiProtocol>("auto");
  const [accountId, setAccountId] = useState("");
  const [preset, setPreset] = useState<ProbePreset>("standard");
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [vendor, setVendor] = useState("custom");
  const [family, setFamily] = useState("custom");

  const [urlInvalid, setUrlInvalid] = useState(false);
  const [modelInvalid, setModelInvalid] = useState(false);
  const [idInvalid, setIdInvalid] = useState(false);

  const [running, setRunning] = useState(false);
  const [samples, setSamples] = useState<ProbeSample[]>([]);
  const [total, setTotal] = useState(60);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const selectedEndpoint = useMemo(
    () => savedEndpoints.find((ep) => ep.id === selectedEndpointId) ?? null,
    [savedEndpoints, selectedEndpointId]
  );

  const handleClose = () => {
    if (running) {
      abortRef.current?.abort();
      setRunning(false);
    }
    onClose();
  };

  const handlePickEndpoint = (epId: string) => {
    setSelectedEndpointId(epId);
    const ep = savedEndpoints.find((x) => x.id === epId);
    if (!ep) return;
    setBaseUrl(ep.url);
    setProtocol(ep.protocol);
    setApiKey("");
    setUrlInvalid(false);
    if (ep.defaultModel) {
      setModel(ep.defaultModel);
      if (!idTouched) setId(ep.defaultModel);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    setError(null);
    setSamples([]);
    setTotal(
      preset === "quick" ? 30 : preset === "standard" ? 60 : preset === "deep" ? 120 : 32
    );
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await runEnrollStream(
        {
          endpointId: selectedEndpointId || undefined,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim() || undefined,
          model: model.trim(),
          protocol,
          accountId: accountId.trim() || undefined,
          preset,
          id: id.trim(),
          displayName: displayName.trim() || id.trim(),
          vendor: vendor.trim() || "custom",
          family: family.trim() || "custom",
          locale,
          concurrency,
        },
        {
          onStart: (d) => {
            if (typeof d.total === "number" && d.total > 0) setTotal(d.total);
          },
          onSample: (d) => setSamples((prev) => [...prev, d.sample]),
          onResult: (res) => {
            onAnnounce(strings.results.savedBaselineDone);
            onSaved(res.savedModel);
            setRunning(false);
            onClose();
          },
          onError: (msg) => setError(msg),
        },
        controller.signal
      );
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setError((err as Error).message);
      }
    } finally {
      setRunning(false);
    }
  };

  return (
    <NativeModal
      open={open}
      onClose={handleClose}
      title={strings.library.enrollTitle}
      narrow
      dismissible={!running}
      closeLabel={strings.common.close}
    >
      <p style={{ marginTop: 0, fontSize: "12.5px", color: "var(--ink-2)" }}>
        {strings.library.enrollDesc}
      </p>

      <form onSubmit={handleSubmit} noValidate>
        {savedEndpoints.length > 0 && (
          <>
            <label className="fl" htmlFor="enroll-saved-ep">
              <span>{strings.check.savedEndpointsLabel}</span>
            </label>
            <select
              id="enroll-saved-ep"
              className="in"
              value={selectedEndpointId}
              onChange={(e) => handlePickEndpoint(e.target.value)}
            >
              <option value="">{strings.check.savedEndpointNone}</option>
              {savedEndpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.name} ({ep.url}){ep.isDefault ? " ★" : ""}
                </option>
              ))}
            </select>
          </>
        )}

        <label className="fl" htmlFor="enroll-url">
          <span>{strings.check.baseUrlLabel}</span>
        </label>
        <input
          id="enroll-url"
          type="url"
          required
          className="in mono"
          value={baseUrl}
          aria-invalid={urlInvalid || undefined}
          onBlur={(e) => setUrlInvalid(!e.currentTarget.validity.valid)}
          onInvalid={(e) => setUrlInvalid(!e.currentTarget.validity.valid)}
          onInput={(e) => {
            setBaseUrl(e.currentTarget.value);
            if (e.currentTarget.validity.valid) setUrlInvalid(false);
          }}
          placeholder={strings.check.baseUrlPlaceholder}
        />

        <label className="fl" htmlFor="enroll-key">
          <span>{strings.check.apiKeyLabel}</span>
          {selectedEndpoint?.hasKey && !apiKey && (
            <span className="hint">
              {strings.check.endpointUsingStoredKey(selectedEndpoint.keyMasked)}
            </span>
          )}
        </label>
        <div className="in-wrap">
          <input
            id="enroll-key"
            type={showKey ? "text" : "password"}
            className="in mono"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              selectedEndpoint?.hasKey
                ? selectedEndpoint.keyMasked
                : strings.check.apiKeyPlaceholder
            }
            autoComplete="off"
          />
          <button
            type="button"
            className="ibtn"
            aria-label={showKey ? strings.check.hideKey : strings.check.showKey}
            aria-pressed={showKey}
            onClick={() => setShowKey((v) => !v)}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
              <path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" />
              <circle cx="8" cy="8" r="2" />
            </svg>
          </button>
        </div>

        <label className="fl" htmlFor="enroll-model">
          <span>{strings.check.modelLabel}</span>
        </label>
        <input
          id="enroll-model"
          type="text"
          required
          className="in mono"
          value={model}
          aria-invalid={modelInvalid || undefined}
          onBlur={(e) => setModelInvalid(!e.currentTarget.validity.valid)}
          onInvalid={(e) => setModelInvalid(!e.currentTarget.validity.valid)}
          onInput={(e) => {
            const v = e.currentTarget.value;
            setModel(v);
            if (!idTouched) setId(v);
            if (e.currentTarget.validity.valid) setModelInvalid(false);
          }}
          placeholder={strings.check.modelPlaceholder}
        />

        <label className="fl" htmlFor="enroll-id">
          <span>{strings.library.enrollIdLabel}</span>
        </label>
        <input
          id="enroll-id"
          type="text"
          required
          className="in mono"
          value={id}
          aria-invalid={idInvalid || undefined}
          onBlur={(e) => setIdInvalid(!e.currentTarget.validity.valid)}
          onInvalid={(e) => setIdInvalid(!e.currentTarget.validity.valid)}
          onInput={(e) => {
            setIdTouched(true);
            setId(e.currentTarget.value);
            if (e.currentTarget.validity.valid) setIdInvalid(false);
          }}
          placeholder="my-team/private-model-v1"
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
          <div>
            <label className="fl" htmlFor="enroll-display">
              <span>{strings.library.enrollDisplayNameLabel}</span>
            </label>
            <input
              id="enroll-display"
              type="text"
              className="in"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Private Model v1"
            />
          </div>

          <div>
            <label className="fl" htmlFor="enroll-vendor">
              <span>{strings.library.enrollVendorLabel}</span>
            </label>
            <input
              id="enroll-vendor"
              type="text"
              className="in"
              value={vendor}
              onChange={(e) => setVendor(e.target.value)}
              placeholder="custom"
            />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
          <div>
            <label className="fl" htmlFor="enroll-mode">
              <span>{strings.check.modeLabel}</span>
            </label>
            <select
              id="enroll-mode"
              className="in"
              value={preset}
              onChange={(e) => setPreset(e.target.value as ProbePreset)}
            >
              <option value="quick">{strings.check.modes.quick}</option>
              <option value="standard">{strings.check.modes.standard}</option>
              <option value="deep">{strings.check.modes.deep}</option>
              <option value="stealth">{strings.check.modes.stealth}</option>
            </select>
          </div>

          <div>
            <label className="fl" htmlFor="enroll-protocol">
              <span>{strings.check.protocolLabel}</span>
            </label>
            <select
              id="enroll-protocol"
              className="in"
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as ApiProtocol)}
            >
              {SELECTABLE_PROTOCOLS.map((p) => (
                <option key={p} value={p}>
                  {formatProtocolLabel(p, locale)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {(protocol === "cloudflare" || protocol === "cloudflare-gateway") && (
          <>
            <label className="fl" htmlFor="enroll-cf-account">
              <span>{strings.check.accountIdLabel}</span>
            </label>
            <input
              id="enroll-cf-account"
              type="text"
              className="in mono"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              placeholder={strings.check.accountIdPlaceholder}
              autoComplete="off"
            />
          </>
        )}

        {error && (
          <div className="notice-bar is-error" style={{ marginTop: "14px", marginBottom: 0 }} role="alert">
            <span>
              {strings.common.errorPrefix}
              {error}
            </span>
          </div>
        )}

        {(running || samples.length > 0) && (
          <div style={{ marginTop: "16px" }}>
            <div className="fl" style={{ marginTop: 0 }}>
              <span>{strings.probing.progressLabel}</span>
              <span className="mono">
                {samples.length}/{total}
              </span>
            </div>
            <div className="ticks">
              {Array.from({ length: Math.min(120, total) }).map((_, idx) => {
                const s = samples[idx];
                if (!s) return <i key={idx} />;
                const hx =
                  s.parsed?.status === "valid" && s.parsed.rgb
                    ? s.parsed.canonical_hex ?? rgb255ToHex(s.parsed.rgb)
                    : null;
                return hx ? (
                  <i key={idx} className="on" style={{ backgroundColor: safeCssHex(hx) }} />
                ) : (
                  <i key={idx} className="bad" />
                );
              })}
            </div>
          </div>
        )}

        <div style={{ marginTop: "18px" }}>
          {running ? (
            <button
              type="button"
              className="btn-run is-stop"
              style={{ marginTop: 0 }}
              onClick={() => abortRef.current?.abort()}
            >
              <span>{strings.check.stopBtn}</span>
              <span>ESC</span>
            </button>
          ) : (
            <button type="submit" className="btn-run" style={{ marginTop: 0 }}>
              <span>{strings.library.enrollSubmitBtn}</span>
              <span>↵</span>
            </button>
          )}
        </div>
      </form>
    </NativeModal>
  );
};
