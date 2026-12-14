"use client";

// Sécurité des formulaires, partagée par tous les espaces (candidat, examinateur,
// surveillant, admin) :
//  - règles de robustesse des mots de passe (mêmes règles que le backend,
//    backend/app/core/mot_de_passe.py) et liste qui se coche au fil de la saisie ;
//  - captcha Cloudflare Turnstile sur la connexion et « mot de passe oublié »
//    (backend/app/core/captcha.py). Sans NEXT_PUBLIC_TURNSTILE_SITE_KEY, il est désactivé.

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";

// ── Mots de passe ─────────────────────────────────────────────────────────────

const estSpecial = (c: string) => !/[\p{L}\p{N}\s]/u.test(c);

export function reglesMotDePasse(p: string) {
  const car = Array.from(p);
  return [
    { label: "8 caractères minimum", ok: car.length >= 8 },
    { label: "1 majuscule", ok: car.some((c) => c !== c.toLowerCase()) },
    { label: "1 minuscule", ok: car.some((c) => c !== c.toUpperCase()) },
    { label: "1 caractère spécial (! ? @ # …)", ok: car.some(estSpecial) },
  ];
}

export const motDePasseValide = (p: string) => reglesMotDePasse(p).every((r) => r.ok);

export const MESSAGE_REGLES =
  "Le mot de passe doit contenir au moins 8 caractères, dont une majuscule, une minuscule et un caractère spécial.";

// Liste des règles, cochées au fil de la saisie
export function ReglesMotDePasse({ valeur, className = "" }: { valeur: string; className?: string }) {
  return (
    <ul className={`grid grid-cols-1 gap-y-1 text-xs ${className}`} aria-live="polite">
      {reglesMotDePasse(valeur).map((r) => (
        <li key={r.label} className={`flex items-center gap-1.5 ${r.ok ? "text-green-800" : "text-gray-800"}`}>
          {r.ok
            ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
            : <span className="grid h-3.5 w-3.5 shrink-0 place-items-center" aria-hidden><span className="h-1.5 w-1.5 rounded-full bg-gray-500" /></span>}
          <span>{r.label}</span>
          <span className="sr-only">{r.ok ? "(respecté)" : "(manquant)"}</span>
        </li>
      ))}
    </ul>
  );
}

// ── Captcha (Cloudflare Turnstile) ────────────────────────────────────────────

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

type Turnstile = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (id: string) => void;
};
declare global {
  interface Window { turnstile?: Turnstile }
}

let chargement: Promise<Turnstile> | null = null;
function chargerTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!chargement) {
    chargement = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile")));
      s.onerror = () => { chargement = null; reject(new Error("turnstile")); };
      document.head.appendChild(s);
    });
  }
  return chargement;
}

function WidgetTurnstile({ onJeton, onErreur }: { onJeton: (t: string | null) => void; onErreur: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Les callbacks changent à chaque rendu : on garde la dernière version sans recréer le widget
  const cb = useRef({ onJeton, onErreur });
  useEffect(() => { cb.current = { onJeton, onErreur }; });

  useEffect(() => {
    let id: string | null = null;
    let annule = false;
    chargerTurnstile()
      .then((t) => {
        if (annule || !ref.current) return;
        id = t.render(ref.current, {
          sitekey: SITE_KEY,
          language: "fr",
          callback: (jeton: string) => cb.current.onJeton(jeton),
          "expired-callback": () => cb.current.onJeton(null),
          "error-callback": () => { cb.current.onJeton(null); cb.current.onErreur(); },
        });
      })
      .catch(() => cb.current.onErreur());
    return () => {
      annule = true;
      if (id && window.turnstile) window.turnstile.remove(id);
    };
  }, []);

  return <div ref={ref} className="flex justify-center min-h-[65px]" />;
}

/**
 * Captcha d'un formulaire. `element` se place dans le formulaire ; `jeton` part avec la
 * requête (champ « captcha ») ; `pret` indique si l'envoi est possible ; `reinitialiser()`
 * après un échec (un jeton ne sert qu'une fois).
 */
export function useCaptcha() {
  const [jeton, setJeton] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [erreur, setErreur] = useState(false);
  const actif = !!SITE_KEY;
  const element = actif ? (
    <div className="space-y-1">
      <WidgetTurnstile key={version} onJeton={(t) => { setJeton(t); if (t) setErreur(false); }} onErreur={() => setErreur(true)} />
      {erreur && (
        <p className="text-xs text-red-800 text-center">
          La vérification anti-robot n&apos;a pas pu se charger. Rechargez la page.
        </p>
      )}
    </div>
  ) : null;
  return {
    element,
    jeton: jeton ?? "",
    pret: !actif || !!jeton,
    reinitialiser: () => { if (actif) { setJeton(null); setVersion((v) => v + 1); } },
  };
}
