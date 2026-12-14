"use client";

import { API_ESPACE } from "../../_espace/api";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader2, CheckCircle2, Eye, EyeOff, KeyRound } from "lucide-react";
import { RED, AuthCard, PageHeader, Alert, inputClass, inputStyle, primaryButtonClass } from "../_ui";
import { oublierMe, useMotDePasseProvisoire } from "../../_espace/ui";
import { MESSAGE_REGLES, ReglesMotDePasse, motDePasseValide } from "../../_espace/securite";

const API_BASE = API_ESPACE;

// Page ordinaire de l'espace (lien « Accueil », titre à gauche), comme Mes créneaux ou Mes notes ;
// la carte centrée (AuthCard) reste pour la première connexion, où l'on ne peut pas revenir
function CadrePage({ icon, title, subtitle, children }: React.ComponentProps<typeof AuthCard>) {
  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <PageHeader icon={icon} title={title ?? ""} subtitle={subtitle} />
      <div className="max-w-md bg-white rounded-2xl border border-black/5 shadow-sm p-6">{children}</div>
    </div>
  );
}

export default function ChangerMotDePassePage() {
  const router = useRouter();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  // Mot de passe provisoire (1re connexion) : changement obligatoire, pas de retour possible
  const obligatoire = useMotDePasseProvisoire("candidat_token", `${API_BASE}/portal/me`);
  // Un champ visible en clair à la fois n'a pas de sens ici : chacun se montre/masque
  // indépendamment des autres.
  const [visible, setVisible] = useState<Set<number>>(new Set());
  const toggleVisible = (i: number) =>
    setVisible((prev) => {
      const next = new Set(prev);
      next.has(i) ? next.delete(i) : next.add(i);
      return next;
    });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== confirm) {
      setError("Les deux mots de passe ne correspondent pas.");
      return;
    }
    if (!motDePasseValide(next)) {
      setError(MESSAGE_REGLES);
      return;
    }
    const token = sessionStorage.getItem("candidat_token");
    if (!token) {
      router.replace("/candidat");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${API_BASE}/portal/me/change-password`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ current_password: current, new_password: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.detail ?? "Une erreur est survenue.");
        return;
      }
      oublierMe(); // le compte n'est plus « provisoire » : relire …/me
      setSuccess(true);
    } catch {
      setError("Impossible de contacter le serveur.");
    } finally {
      setLoading(false);
    }
  };

  const retour = (
    <Link href="/candidat/accueil" className="text-sm font-medium text-gray-800 hover:text-black hover:underline underline-offset-2">
      ← Retour à l&apos;accueil
    </Link>
  );

  if (success) {
    return (
      <AuthCard
        icon={<CheckCircle2 className="h-6 w-6 text-green-700" />}
        title="Mot de passe modifié"
        subtitle="Votre mot de passe a été mis à jour avec succès."
      >
        <button
          onClick={() => router.push("/candidat/accueil")}
          className={primaryButtonClass}
          style={{ backgroundColor: RED }}
        >
          {obligatoire ? "Accéder à mon espace" : <>Retour à l&apos;accueil</>}
        </button>
      </AuthCard>
    );
  }

  const Cadre = obligatoire ? AuthCard : CadrePage;
  return (
    <Cadre
      icon={<KeyRound className="h-6 w-6" />}
      title={obligatoire ? "Choisissez votre mot de passe" : "Changer mon mot de passe"}
      subtitle={obligatoire
        ? "Première connexion : remplacez le mot de passe provisoire reçu par email par un mot de passe personnel."
        : "Choisissez un nouveau mot de passe."}
      footer={obligatoire ? undefined : retour}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {[
          { label: obligatoire ? "Mot de passe provisoire (reçu par email)" : "Mot de passe actuel", value: current, set: setCurrent, auto: "current-password" },
          { label: "Nouveau mot de passe", value: next, set: setNext, auto: "new-password" },
          { label: "Confirmer le nouveau mot de passe", value: confirm, set: setConfirm, auto: "new-password" },
        ].map(({ label, value, set, auto }, i) => (
          <div key={label} className="space-y-1.5">
            <label className="block text-xs font-semibold text-gray-800 uppercase tracking-wide">
              {label}
            </label>
            <div className="relative">
              <input
                type={visible.has(i) ? "text" : "password"}
                value={value}
                onChange={(e) => set(e.target.value)}
                autoComplete={auto}
                className={`${inputClass} pr-11`}
                style={inputStyle}
              />
              <button
                type="button"
                onClick={() => toggleVisible(i)}
                tabIndex={-1}
                title={visible.has(i) ? "Masquer le mot de passe" : "Afficher le mot de passe"}
                className="absolute right-0 top-0 h-full px-3 flex items-center text-gray-700 hover:text-black transition"
              >
                {visible.has(i) ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {i === 1 && <ReglesMotDePasse valeur={next} className="pt-1" />}
          </div>
        ))}

        {error && <Alert tone="error">{error}</Alert>}

        <button
          type="submit"
          disabled={loading || !current || !motDePasseValide(next) || !confirm}
          className={primaryButtonClass}
          style={{ backgroundColor: RED }}
        >
          {loading && <Loader2 className="h-4 w-4 animate-spin" />}
          {loading ? "Enregistrement…" : "Modifier le mot de passe"}
        </button>
      </form>
    </Cadre>
  );
}
