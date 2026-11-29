"use client";

import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { KeyRound, Eye, EyeOff, Loader2 } from "lucide-react";
import { MESSAGE_REGLES, ReglesMotDePasse, motDePasseValide } from "../../_espace/securite";

const RED = "#C62828";

function ChangePasswordForm() {
  const router = useRouter();
  const params = useSearchParams();
  const forced = params.get("forced") === "1";

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [waking, setWaking] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!motDePasseValide(newPassword)) {
      setError(MESSAGE_REGLES);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Les deux mots de passe ne correspondent pas");
      return;
    }
    setLoading(true);
    setWaking(false);
    const maxAttempts = 4;
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const res = await fetch("/api/auth/change-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
        });
        const data = await res.json().catch(() => null);

        if (res.status === 503 && data?.code === "backend_waking_up" && attempt < maxAttempts) {
          setWaking(true);
          await new Promise((r) => setTimeout(r, attempt * 2500));
          continue;
        }
        setWaking(false);
        if (!res.ok) {
          throw new Error(data?.error ?? "Erreur");
        }
        router.push("/admin");
        router.refresh();
        return;
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erreur");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F5F5F5]">
      <div className="w-full max-w-sm">
        <div className="flex justify-center mb-8">
          <div
            className="h-14 w-14 rounded-2xl flex items-center justify-center shadow-lg"
            style={{ backgroundColor: RED }}
          >
            <KeyRound className="h-6 w-6 text-white" />
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-black/5 p-8">
          <h1 className="text-xl font-semibold text-center mb-1">
            Changer votre mot de passe
          </h1>
          <p className="text-sm text-gray-700 text-center mb-6">
            {forced
              ? "Ce mot de passe vous a été attribué : merci d'en choisir un nouveau."
              : "ENSAE — IP Paris"}
          </p>

          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-gray-800 mb-1.5 uppercase tracking-wide">
                Mot de passe actuel
              </label>
              <input
                type={show ? "text" : "password"}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="••••••••"
                autoFocus
                autoComplete="current-password"
                className="w-full px-4 py-2.5 rounded-lg border border-black/10 bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-black/10 focus:border-black/20"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-800 mb-1.5 uppercase tracking-wide">
                Nouveau mot de passe
              </label>
              <div className="relative">
                <input
                  type={show ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="new-password"
                  className="w-full px-4 py-2.5 pr-10 rounded-lg border border-black/10 bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-black/10 focus:border-black/20"
                />
                <button
                  type="button"
                  onClick={() => setShow((s) => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-700 hover:text-black transition"
                >
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <ReglesMotDePasse valeur={newPassword} className="pt-2" />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-800 mb-1.5 uppercase tracking-wide">
                Confirmer le nouveau mot de passe
              </label>
              <input
                type={show ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="new-password"
                className="w-full px-4 py-2.5 rounded-lg border border-black/10 bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-black/10 focus:border-black/20"
              />
            </div>

            {waking && (
              <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                Le serveur redémarre après une période d&apos;inactivité — nouvelle tentative dans quelques secondes…
              </p>
            )}

            {error && (
              <p className="text-xs text-red-800 bg-red-50 rounded-lg px-3 py-2">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading || !currentPassword || !motDePasseValide(newPassword) || !confirmPassword}
              className="w-full py-2.5 rounded-lg text-sm font-semibold text-white transition disabled:opacity-50"
              style={{ backgroundColor: RED }}
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {waking ? "Réveil du serveur…" : "Enregistrement…"}
                </span>
              ) : (
                "Changer le mot de passe"
              )}
            </button>
          </form>
        </div>

        <p className="text-center text-xs text-gray-700 mt-6">
          Oraux ENSAE — Back-office
        </p>
      </div>
    </div>
  );
}

export default function ChangePasswordPage() {
  return (
    <Suspense>
      <ChangePasswordForm />
    </Suspense>
  );
}
