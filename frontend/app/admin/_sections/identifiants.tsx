"use client";

// Fenêtre « Identifiants générés », commune aux surveillants et aux examinateurs :
// même logique d'envoi (mot de passe provisoire + email) pour les deux rôles.

import React, { useState } from "react";
import { motion } from "framer-motion";
import { CheckCircle2, Copy, Key, Mail } from "lucide-react";

// Réponse du backend à la création ou au renvoi des identifiants
export type IdentifiantsGeneres = {
  nom: string;
  prenom: string;
  email: string;
  plain_password: string;
  email_sent: boolean;
};

export function CredentialsModal({
  nom, prenom, email, plain_password, email_sent, onClose,
}: IdentifiantsGeneres & { onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (text: string, key: string) => {
    const el = document.createElement("textarea");
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand("copy");
    document.body.removeChild(el);
    setCopied(key);
    setTimeout(() => setCopied(null), 1500);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6"
      >
        <div className="flex items-center gap-2 mb-4">
          <Key className="h-5 w-5 text-[#C62828]" />
          <h3 className="text-base font-semibold">Identifiants générés</h3>
        </div>
        <p className="text-sm text-gray-800 mb-4">
          {prenom} {nom} — <span className="font-mono text-xs">{email}</span>
        </p>

        {email_sent ? (
          <div className="flex items-center gap-2 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 mb-4">
            <Mail className="h-4 w-4 shrink-0" />
            Email envoyé à {email}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4">
            <Mail className="h-4 w-4 shrink-0" />
            Email non envoyé (envoi non configuré ou en échec) — communiquez ces identifiants manuellement.
          </div>
        )}

        <div className="space-y-2 mb-3">
          {[
            { label: "Login (email)", value: email, key: "login" },
            { label: "Mot de passe provisoire", value: plain_password, key: "pwd" },
          ].map(({ label, value, key }) => (
            <div key={key} className="flex items-center justify-between bg-gray-50 rounded-lg border px-3 py-2">
              <div>
                <p className="text-[10px] text-gray-700 uppercase tracking-wide">{label}</p>
                <p className="text-sm font-mono font-medium">{value}</p>
              </div>
              <button
                onClick={() => copy(value, key)}
                className="text-gray-700 hover:text-[#C62828] transition"
                title="Copier"
              >
                {copied === key
                  ? <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  : <Copy className="h-4 w-4" />}
              </button>
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-800 mb-5">
          Ce mot de passe ne sera plus affiché après fermeture. Il devra être changé à la première connexion.
        </p>

        <button
          onClick={onClose}
          className="w-full py-2 bg-black text-white text-sm font-semibold rounded-lg hover:bg-black/80 transition"
        >
          Fermer
        </button>
      </motion.div>
    </div>
  );
}
