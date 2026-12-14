"use client";

/**
 * Système de toast + dialogue de confirmation pour l'espace admin.
 *
 * Exports :
 *   ToastProvider    — à placer autour de la page admin (wraps children)
 *   useToast()       — { success, error, warning, info }
 *   useConfirm()     — confirmFn(message, opts?) → Promise<boolean>
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { CheckCircle2, XCircle, AlertTriangle, Info, X } from "lucide-react";

// ── Types ──────────────────────────────────────────────────────────────────────

type ToastKind = "success" | "error" | "warning" | "info";

interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  success: (msg: string) => void;
  error: (msg: string) => void;
  warning: (msg: string) => void;
  info: (msg: string) => void;
}

interface ConfirmState {
  open: boolean;
  message: string;
  confirmLabel: string;
  danger: boolean;
  resolve: ((ok: boolean) => void) | null;
}

// ── Contexts ──────────────────────────────────────────────────────────────────

const ToastCtx = createContext<ToastApi | null>(null);
const ConfirmCtx = createContext<((msg: string, opts?: ConfirmOpts) => Promise<boolean>) | null>(null);

export interface ConfirmOpts {
  confirmLabel?: string;
  danger?: boolean;
}

// ── Toast styles ──────────────────────────────────────────────────────────────

const STYLES: Record<ToastKind, { bg: string; border: string; text: string; icon: React.FC<{ className?: string }> }> = {
  success: {
    bg: "bg-emerald-50",
    border: "border-emerald-200",
    text: "text-emerald-800",
    icon: CheckCircle2,
  },
  error: {
    bg: "bg-red-50",
    border: "border-red-200",
    text: "text-red-800",
    icon: XCircle,
  },
  warning: {
    bg: "bg-amber-50",
    border: "border-amber-300",
    text: "text-amber-800",
    icon: AlertTriangle,
  },
  info: {
    bg: "bg-blue-50",
    border: "border-blue-200",
    text: "text-blue-800",
    icon: Info,
  },
};

const DURATION: Record<ToastKind, number> = {
  success: 3000,
  error: 5000,
  warning: 4500,
  info: 3500,
};

// ── ToastContainer ─────────────────────────────────────────────────────────────

function ToastContainer({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 pointer-events-none" style={{ maxWidth: 380 }}>
      <AnimatePresence initial={false}>
        {toasts.map((t) => <ToastItem key={t.id} toast={t} onDismiss={onDismiss} />)}
      </AnimatePresence>
    </div>
  );
}

// Un toast disparaît seul après DURATION, mais son minuteur est en pause tant que la souris
// est dessus (le temps de lire) ou que l'onglet est caché (message non vu).
function ToastItem({ toast: t, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const s = STYLES[t.kind];
  const Icon = s.icon;
  const [survol, setSurvol] = useState(false);
  const [ongletCache, setOngletCache] = useState(false);
  const restant = useRef(DURATION[t.kind]);

  useEffect(() => {
    const maj = () => setOngletCache(document.hidden);
    maj();
    document.addEventListener("visibilitychange", maj);
    return () => document.removeEventListener("visibilitychange", maj);
  }, []);

  useEffect(() => {
    if (survol || ongletCache) return;
    const debut = Date.now();
    const minuteur = setTimeout(() => onDismiss(t.id), restant.current);
    return () => {
      clearTimeout(minuteur);
      restant.current = Math.max(800, restant.current - (Date.now() - debut));
    };
  }, [survol, ongletCache, t.id, onDismiss]);

  return (
    <motion.div
      initial={{ opacity: 0, y: -12, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -8, scale: 0.95 }}
      transition={{ duration: 0.18 }}
      onMouseEnter={() => setSurvol(true)}
      onMouseLeave={() => setSurvol(false)}
      role={t.kind === "error" ? "alert" : "status"}
      className={`pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl border shadow-md text-sm font-medium ${s.bg} ${s.border} ${s.text}`}
    >
      <Icon className="h-4 w-4 shrink-0 mt-0.5" />
      <span className="flex-1 leading-snug">{t.message}</span>
      <button
        onClick={() => onDismiss(t.id)}
        aria-label="Fermer"
        className="opacity-50 hover:opacity-100 transition-opacity shrink-0 mt-0.5 rounded outline-none focus-visible:ring-2 focus-visible:ring-current"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </motion.div>
  );
}

// ── ConfirmDialog ─────────────────────────────────────────────────────────────

// Clavier : Échap annule ; à l'ouverture le focus va sur « Confirmer » (Entrée valide),
// ou sur « Annuler » pour une action dangereuse (Entrée ne supprime rien par mégarde).
// À la fermeture, le focus revient là où il était.
const BOUTON_CONFIRM = "px-4 py-2 text-sm rounded-lg transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100 outline-none focus-visible:ring-2 focus-visible:ring-offset-1";

function ConfirmDialog({ state, onResolve }: { state: ConfirmState; onResolve: (ok: boolean) => void }) {
  const resoudre = useRef(onResolve);
  useEffect(() => { resoudre.current = onResolve; });
  useEffect(() => {
    if (!state.open) return;
    const precedent = document.activeElement as HTMLElement | null;
    // Capture : passe avant les fenêtres (Modal) ouvertes dessous, qui ne se ferment pas
    const touche = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      resoudre.current(false);
    };
    window.addEventListener("keydown", touche, true);
    return () => {
      window.removeEventListener("keydown", touche, true);
      precedent?.focus?.();
    };
  }, [state.open]);

  const ease = [0.23, 1, 0.32, 1] as const;
  return (
    <AnimatePresence>
      {state.open && (
    <motion.div
      key="confirmation"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: 0.15, ease } }}
      exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.12, ease } }}
      className="fixed inset-0 z-[9998] flex items-center justify-center p-4 bg-black/40"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1, transition: { duration: 0.15, ease } }}
        exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12, ease } }}
        role="alertdialog"
        aria-modal="true"
        className="bg-white rounded-2xl shadow-2xl w-full max-w-sm p-6"
      >
        <p className="text-sm text-gray-900 leading-relaxed mb-5 whitespace-pre-line">{state.message}</p>
        <div className="flex justify-end gap-2">
          <button
            onClick={() => onResolve(false)}
            autoFocus={state.danger}
            className={`${BOUTON_CONFIRM} border border-black/10 hover:bg-black/5 font-medium focus-visible:ring-black/30`}
          >
            Annuler
          </button>
          <button
            onClick={() => onResolve(true)}
            autoFocus={!state.danger}
            className={`${BOUTON_CONFIRM} font-semibold text-white ${
              state.danger ? "bg-red-600 hover:bg-red-700 focus-visible:ring-red-600/50" : "bg-black hover:bg-black/80 focus-visible:ring-black/40"
            }`}
          >
            {state.confirmLabel}
          </button>
        </div>
      </motion.div>
    </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── Provider ──────────────────────────────────────────────────────────────────

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirm, setConfirm] = useState<ConfirmState>({
    open: false,
    message: "",
    confirmLabel: "Confirmer",
    danger: false,
    resolve: null,
  });
  const counter = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Chargements en échec (erreurChargement, commun.tsx) : un toast, pas de doublon rapproché
  const dernierEchec = useRef({ message: "", t: 0 });
  useEffect(() => {
    const surEchec = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail || "";
      const maintenant = Date.now();
      if (dernierEchec.current.message === detail && maintenant - dernierEchec.current.t < 8000) return;
      dernierEchec.current = { message: detail, t: maintenant };
      const id = ++counter.current;
      const texte = "Impossible de charger certaines données" + (detail && detail.length < 160 ? ` : ${detail}` : "") + ". Rechargez la page pour réessayer.";
      setToasts((prev) => [...prev, { id, kind: "error", message: texte }]);
    };
    window.addEventListener("admin:erreur-chargement", surEchec);
    return () => window.removeEventListener("admin:erreur-chargement", surEchec);
  }, []);

  const push = useCallback((kind: ToastKind, message: string) => {
    const id = ++counter.current;
    setToasts((prev) => [...prev, { id, kind, message }]);
  }, []);

  const toast: ToastApi = {
    success: (msg) => push("success", msg),
    error: (msg) => push("error", msg),
    warning: (msg) => push("warning", msg),
    info: (msg) => push("info", msg),
  };

  const confirmFn = useCallback(
    (message: string, opts: ConfirmOpts = {}): Promise<boolean> =>
      new Promise((resolve) => {
        setConfirm({
          open: true,
          message,
          confirmLabel: opts.confirmLabel ?? "Confirmer",
          danger: opts.danger ?? false,
          resolve,
        });
      }),
    []
  );

  const handleConfirmResolve = (ok: boolean) => {
    confirm.resolve?.(ok);
    setConfirm((s) => ({ ...s, open: false, resolve: null }));
  };

  return (
    // reducedMotion="user" : si le système demande de réduire les animations, les
    // déplacements et changements de taille sont supprimés (les fondus restent)
    <MotionConfig reducedMotion="user">
    <ToastCtx.Provider value={toast}>
      <ConfirmCtx.Provider value={confirmFn}>
        {children}
        <ToastContainer toasts={toasts} onDismiss={dismiss} />
        <ConfirmDialog state={confirm} onResolve={handleConfirmResolve} />
      </ConfirmCtx.Provider>
    </ToastCtx.Provider>
    </MotionConfig>
  );
}

// ── Hooks ─────────────────────────────────────────────────────────────────────

export function useToast(): ToastApi {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

export function useConfirm(): (msg: string, opts?: ConfirmOpts) => Promise<boolean> {
  const ctx = useContext(ConfirmCtx);
  if (!ctx) throw new Error("useConfirm must be used inside <ToastProvider>");
  return ctx;
}
