"""
Service d'envoi d'emails — via l'API HTTP de Brevo si BREVO_API_KEY est défini, sinon SMTP.

L'API HTTP (HTTPS, port 443) est à privilégier en production : l'hébergeur du backend
(Render) bloque les connexions SMTP sortantes (« [Errno 101] Network is unreachable »).

Configuration via variables d'environnement :
  BREVO_API_KEY — clé d'API Brevo (https://app.brevo.com → SMTP & API → Clés API)
  EMAIL_FROM    — adresse expéditrice (doit être validée dans Brevo ; défaut = SMTP_FROM)
  EMAIL_FROM_NAME — nom affiché de l'expéditeur (défaut « Oraux ECG — ENSAE »)
  SMTP_SERVER   — ex: smtp.gmail.com
  SMTP_PORT     — défaut 587 (STARTTLS)
  SMTP_USER     — adresse d'expédition / login SMTP
  SMTP_PASSWORD — mot de passe SMTP
  SMTP_FROM     — adresse d'expédition affichée (défaut = SMTP_USER)
  SITE_URL      — URL publique de la plateforme (pour les liens dans les emails)

Si ni BREVO_API_KEY ni SMTP_SERVER ne sont définis, les envois sont ignorés (mode dev).
"""
from __future__ import annotations

import json
import os
import smtplib
import urllib.error
import urllib.request
from html import escape
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Optional

SMTP_SERVER = os.environ.get("SMTP_SERVER", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
SMTP_FROM = os.environ.get("SMTP_FROM", SMTP_USER)
SITE_URL = os.environ.get("SITE_URL", "https://oraux-tau.vercel.app")
BREVO_API_KEY = os.environ.get("BREVO_API_KEY", "")
EMAIL_FROM = os.environ.get("EMAIL_FROM", "") or SMTP_FROM
EMAIL_FROM_NAME = os.environ.get("EMAIL_FROM_NAME", "Oraux ECG — ENSAE")


def email_configure() -> bool:
    """Vrai si un moyen d'envoi (API Brevo ou SMTP complet) est configuré."""
    return bool(BREVO_API_KEY) or bool(SMTP_SERVER and SMTP_USER and SMTP_PASSWORD)


def _send_brevo(to: str, subject: str, body_html: str) -> bool:
    """Envoi via l'API transactionnelle de Brevo (HTTPS)."""
    payload = {
        "sender": {"email": EMAIL_FROM, "name": EMAIL_FROM_NAME},
        "to": [{"email": to}],
        "subject": subject,
        "htmlContent": body_html,
    }
    req = urllib.request.Request(
        "https://api.brevo.com/v3/smtp/email",
        data=json.dumps(payload).encode("utf-8"),
        headers={"api-key": BREVO_API_KEY, "Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            print(f"[email] Envoyé (Brevo) → {to} | {subject} [{resp.status}]", flush=True)
            return True
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:300]
        print(f"[email] Erreur envoi (Brevo {exc.code}) → {to} : {detail}", flush=True)
        return False
    except Exception as exc:
        print(f"[email] Erreur envoi (Brevo) → {to} : {exc}", flush=True)
        return False


def send_email(to: str, subject: str, body_html: str) -> bool:
    """
    Envoie un email HTML.
    Retourne True si l'envoi a réussi, False sinon (rien de configuré ou erreur).
    """
    if BREVO_API_KEY:
        if not EMAIL_FROM:
            print("[email] EMAIL_FROM manquant — requis pour l'envoi via Brevo", flush=True)
            return False
        return _send_brevo(to, subject, body_html)
    if not SMTP_SERVER or not SMTP_USER or not SMTP_PASSWORD:
        print(f"[email] Envoi non configuré (ni BREVO_API_KEY ni SMTP) — email ignoré vers {to} | {subject}", flush=True)
        return False
    try:
        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = SMTP_FROM
        msg["To"] = to
        msg.attach(MIMEText(body_html, "html", "utf-8"))
        with smtplib.SMTP(SMTP_SERVER, SMTP_PORT, timeout=10) as server:
            server.ehlo()
            server.starttls()
            server.login(SMTP_USER, SMTP_PASSWORD)
            server.sendmail(SMTP_FROM, [to], msg.as_string())
        print(f"[email] Envoyé → {to} | {subject}", flush=True)
        return True
    except Exception as exc:
        print(f"[email] Erreur envoi → {to} : {exc}", flush=True)
        return False


_JOURS_FR = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"]
_MOIS_FR = ["", "janvier", "février", "mars", "avril", "mai", "juin",
            "juillet", "août", "septembre", "octobre", "novembre", "décembre"]


def date_fr(d) -> str:
    """date(2026, 9, 2) → « mercredi 2 septembre 2026 » (pour le corps des emails)."""
    return f"{_JOURS_FR[d.weekday()]} {d.day} {_MOIS_FR[d.month]} {d.year}"


def build_from_template(db, code: str, variables: dict) -> Optional[tuple]:
    """
    (sujet, corps_html) du Message-type `code` (éditable dans Paramétrages), variables
    substituées — ou None si le modèle est absent ou vide. Séparé de l'envoi pour que
    l'envoi (lent) parte en tâche de fond, après la réponse HTTP, sans session DB ouverte.
    """
    from app.models.message_type import MessageType
    tpl = db.query(MessageType).filter_by(code=code).first()
    if not tpl:
        # Modèle pas encore créé en base : on le crée avec sa valeur par défaut
        from app.api.parametrages import init_message_types
        init_message_types(db)
        tpl = db.query(MessageType).filter_by(code=code).first()
    sujet = tpl.sujet if tpl else None
    corps = tpl.corps_html if tpl else None
    if not sujet or not corps:
        # Modèle vidé dans Paramétrages : on retombe sur le texte par défaut plutôt que de
        # ne rien envoyer sans prévenir personne.
        from app.api.parametrages import MESSAGE_TYPE_DEFAULTS
        defaut = MESSAGE_TYPE_DEFAULTS.get(code)
        if not defaut:
            return None
        sujet, corps = sujet or defaut["sujet"], corps or defaut["corps_html"]
    try:
        return sujet.format(**variables), corps.format(**variables)
    except (KeyError, IndexError, ValueError):
        # Variable inconnue ou accolade isolée saisie par l'admin : on envoie le texte
        # tel quel plutôt que de ne rien envoyer.
        return sujet, corps


def preparer_convocation(db, candidat, epreuves) -> Optional[tuple]:
    """
    (destinataire, sujet, corps) de l'email CONVOCATION (Message-type éditable dans
    Paramétrages) pour le triplet auquel le candidat vient de s'inscrire — ou None s'il n'a
    pas d'adresse. {epreuves} = tableau matière / préparation / examen / salles.
    Appelée avant le commit ; l'envoi part en tâche de fond (send_email).
    """
    if candidat is None or not candidat.email or not epreuves:
        return None
    from app.models.demi_journee import DemiJournee
    dj = db.get(DemiJournee, epreuves[0].demi_journee_id)
    if dj is None:
        return None
    message = build_from_template(db, "CONVOCATION", {
        "prenom": candidat.prenom, "nom": candidat.nom, "date": date_fr(dj.date),
        "epreuves": tableau_epreuves(dj.date, epreuves), "url": f"{SITE_URL.rstrip('/')}/candidat",
    })
    return (candidat.email, *message) if message else None


def preparer_changement_creneau(db, candidat, epreuves, ancienne_date) -> Optional[tuple]:
    """
    (destinataire, sujet, corps) de l'email CHANGEMENT_CRENEAU (Message-type éditable dans
    Paramétrages) pour un candidat qui vient de changer lui-même de créneau — ou None s'il
    n'a pas d'adresse. Mêmes variables que la convocation, plus {ancienne_date}.
    Envoyé quel que soit le réglage « Envoyer les convocations aux candidats ».
    """
    if candidat is None or not candidat.email or not epreuves:
        return None
    from app.models.demi_journee import DemiJournee
    dj = db.get(DemiJournee, epreuves[0].demi_journee_id)
    if dj is None:
        return None
    message = build_from_template(db, "CHANGEMENT_CRENEAU", {
        "prenom": candidat.prenom, "nom": candidat.nom, "date": date_fr(dj.date),
        "ancienne_date": date_fr(ancienne_date) if ancienne_date else "créneau précédent",
        "epreuves": tableau_epreuves(dj.date, epreuves), "url": f"{SITE_URL.rstrip('/')}/candidat",
    })
    return (candidat.email, *message) if message else None


def preparer_rappel(db, candidat, epreuves, jours: int) -> Optional[tuple]:
    """
    (destinataire, sujet, corps) de l'email RAPPEL (Message-type éditable dans Paramétrages),
    envoyé J-2 et J-1 à 12 h (services/rappels.py) — ou None sans adresse ni épreuve.
    Mêmes variables que la convocation, plus {jours}.
    """
    if candidat is None or not candidat.email or not epreuves:
        return None
    from app.models.demi_journee import DemiJournee
    dj = db.get(DemiJournee, epreuves[0].demi_journee_id)
    if dj is None:
        return None
    message = build_from_template(db, "RAPPEL", {
        "prenom": candidat.prenom, "nom": candidat.nom, "date": date_fr(dj.date), "jours": jours,
        "epreuves": tableau_epreuves(dj.date, epreuves), "url": f"{SITE_URL.rstrip('/')}/candidat",
    })
    return (candidat.email, *message) if message else None


def tableau_epreuves(jour, epreuves) -> str:
    """Tableau HTML matière / préparation / examen / salles des épreuves d'un triplet."""
    from datetime import datetime as _dt, timedelta as _td

    def hm(t) -> str:
        return str(t)[:5]

    def prepa(e) -> str:
        if not e.preparation_minutes:
            return "—"
        debut = _dt.combine(jour, e.heure_debut) - _td(minutes=e.preparation_minutes)
        return debut.strftime("%H:%M")

    cell = 'style="padding:6px 10px;border:1px solid #ddd"'
    lignes = "".join(
        f"<tr><td {cell}><strong>{escape(e.matiere)}</strong></td>"
        f"<td {cell}>{prepa(e)}</td>"
        f"<td {cell}>{hm(e.heure_debut)} – {hm(e.heure_fin)}</td>"
        f"<td {cell}>{escape(e.salle_preparation.intitule) if e.salle_preparation else '—'}</td>"
        f"<td {cell}>{escape(e.salle.intitule) if e.salle else 'communiquée ultérieurement'}</td></tr>"
        for e in sorted(epreuves, key=lambda x: x.heure_debut)
    )
    entete = "".join(
        f'<th style="padding:6px 10px;border:1px solid #ddd;background:#f5f5f5;text-align:left">{h}</th>'
        for h in ("Matière", "Préparation", "Examen", "Salle de préparation", "Salle d'examen")
    )
    return f'<table style="border-collapse:collapse;font-size:14px"><tr>{entete}</tr>{lignes}</table>'


def preparer_desinscription(db, candidat, epreuves) -> Optional[tuple]:
    """
    (destinataire, sujet, corps) de l'email DESINSCRIPTION (Message-type éditable dans
    Paramétrages) pour un candidat dont l'inscription vient d'être annulée — ou None s'il
    n'a pas d'adresse ou si l'inscription n'avait plus d'épreuve. `epreuves` = épreuves de
    l'inscription annulée, pour retrouver la date de passage.
    Appelée avant le commit ; l'envoi lui-même part en tâche de fond (send_email).
    """
    if candidat is None or not candidat.email or not epreuves:
        return None
    from app.models.demi_journee import DemiJournee
    dates = [dj.date for dj in (db.get(DemiJournee, e.demi_journee_id) for e in epreuves) if dj is not None]
    if not dates:
        return None
    message = build_from_template(db, "DESINSCRIPTION", {
        "prenom": candidat.prenom, "nom": candidat.nom, "date": date_fr(min(dates)),
        "url": f"{SITE_URL.rstrip('/')}/candidat",
    })
    return (candidat.email, *message) if message else None


# ── Identifiants surveillant / examinateur ────────────────────────────────────
# Un seul modèle pour les deux rôles : IDENTIFIANTS_INTERVENANT (éditable dans Paramétrages,
# variable {role}), sinon modèle intégré ci-dessous.

_IDENTIFIANTS_SUBJECT = "Accès à la plateforme des oraux ECG — vos identifiants"

_IDENTIFIANTS_BODY = """\
<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
  <h2 style="color:#C62828">Oraux ECG — Identifiants de connexion</h2>
  <p>Bonjour <strong>{prenom} {nom}</strong>,</p>
  <p>Vous avez été ajouté(e) comme {role} sur la plateforme des oraux ECG.
     Voici vos identifiants :</p>
  <table style="border-collapse:collapse;margin:16px 0">
    <tr>
      <td style="padding:6px 16px 6px 0;color:#555;font-weight:bold">Login&nbsp;:</td>
      <td style="padding:6px 0"><code style="background:#f5f5f5;padding:2px 6px;border-radius:4px">{login}</code></td>
    </tr>
    <tr>
      <td style="padding:6px 16px 6px 0;color:#555;font-weight:bold">Mot de passe&nbsp;:</td>
      <td style="padding:6px 0"><code style="background:#f5f5f5;padding:2px 6px;border-radius:4px">{password}</code></td>
    </tr>
  </table>
  <p>
    <a href="{url}" style="background:#C62828;color:white;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold">
      Accéder à la plateforme
    </a>
  </p>
  <p style="color:#888;font-size:13px;margin-top:24px">
    Ce mot de passe est provisoire et valable 24 heures : vous choisirez votre mot de passe
    définitif à la première connexion.<br>
    Si vous avez reçu cet email par erreur, ignorez-le.
  </p>
</div>
"""


CODE_IDENTIFIANTS = "IDENTIFIANTS_INTERVENANT"

# espace → valeur de {role} dans le modèle
_ROLES_IDENTIFIANTS = {
    "surveillant": "surveillant(e)",
    "examinateur": "examinateur·rice",
}


def build_credentials(espace: str, prenom: str, nom: str, login: str, plain_password: str, db=None) -> tuple:
    """
    (sujet, corps_html) de l'email d'identifiants pour `espace` (« surveillant » ou
    « examinateur ») : modèle IDENTIFIANTS_INTERVENANT s'il existe, sinon modèle intégré.
    Les valeurs sont échappées (HTML) avant d'être insérées dans le modèle.
    """
    variables = {
        "prenom": escape(prenom or ""),
        "nom": escape(nom or ""),
        "login": escape(login or ""),
        "password": escape(plain_password),
        "url": f"{SITE_URL.rstrip('/')}/{espace}",
        "role": _ROLES_IDENTIFIANTS[espace],
    }
    if db is not None:
        message = build_from_template(db, CODE_IDENTIFIANTS, variables)
        if message:
            return message
    return _IDENTIFIANTS_SUBJECT, _IDENTIFIANTS_BODY.format(**variables)


def send_credentials(espace: str, to_email: str, prenom: str, nom: str, login: str, plain_password: str, db=None) -> bool:
    """Construit puis envoie l'email d'identifiants. True si l'envoi a réussi."""
    subject, body = build_credentials(espace, prenom, nom, login, plain_password, db=db)
    return send_email(to_email, subject, body)


def send_credentials_surveillant(to_email: str, prenom: str, nom: str, login: str, plain_password: str, db=None) -> bool:
    return send_credentials("surveillant", to_email, prenom, nom, login, plain_password, db=db)


def send_credentials_examinateur(to_email: str, prenom: str, nom: str, login: str, plain_password: str, db=None) -> bool:
    return send_credentials("examinateur", to_email, prenom, nom, login, plain_password, db=db)


# ── Identifiants candidat (Message-type ADMISSIBILITE) ────────────────────────

def build_admissibilite(db, prenom: str, nom: str, login: str, plain_password: str) -> tuple:
    """(sujet, corps_html) de l'email ADMISSIBILITE — modèle de Paramétrages, sinon modèle par défaut."""
    variables = {
        "prenom": escape(prenom or ""),
        "nom": escape(nom or ""),
        "login": escape(login or ""),
        "password": escape(plain_password),
        "url": f"{SITE_URL.rstrip('/')}/candidat",
    }
    message = build_from_template(db, "ADMISSIBILITE", variables) if db is not None else None
    if message:
        return message
    from app.api.parametrages import MESSAGE_TYPE_DEFAULTS
    defaut = MESSAGE_TYPE_DEFAULTS["ADMISSIBILITE"]
    return defaut["sujet"].format(**variables), defaut["corps_html"].format(**variables)


def envoyer_admissibilite_tache_fond(to: str, prenom: str, nom: str, login: str, plain: str) -> None:
    """Tâche de fond (imports) : sa propre session, celle de la requête est fermée à ce stade."""
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        send_email(to, *build_admissibilite(db, prenom, nom, login, plain))
    except Exception as e:  # un échec d'envoi ne doit pas interrompre les suivants
        print(f"[email] identifiants candidat non envoyés à {to} : {e}", flush=True)
    finally:
        db.close()


def envoyer_identifiants_tache_fond(espace: str, to: str, prenom: str, nom: str, plain: str) -> None:
    """Tâche de fond (imports) : sa propre session, celle de la requête est fermée à ce stade."""
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        send_credentials(espace, to, prenom, nom, to, plain, db=db)
    except Exception as e:  # un échec d'envoi ne doit pas interrompre les suivants
        print(f"[email] identifiants {espace} non envoyés à {to} : {e}", flush=True)
    finally:
        db.close()


# ── Mot de passe oublié (candidat) ────────────────────────────────────────────

_RESET_MDP_SUBJECT = "Réinitialisation de votre mot de passe — oraux ECG"

_RESET_MDP_BODY = """\
<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#111">
  <h2 style="color:#C62828">Oraux ECG — Mot de passe oublié</h2>
  <p>Bonjour <strong>{prenom} {nom}</strong>,</p>
  <p>Vous avez demandé la réinitialisation du mot de passe de votre compte
     (login&nbsp;: <strong>{login}</strong>).</p>
  <p>Cliquez sur le bouton ci-dessous pour choisir un nouveau mot de passe.
     Ce lien est valable <strong>{minutes} minutes</strong> et ne peut servir qu'une fois.</p>
  <p style="margin:24px 0">
    <a href="{url}" style="background:#C62828;color:white;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold">
      Choisir un nouveau mot de passe
    </a>
  </p>
  <p style="font-size:13px">Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur&nbsp;:<br>
     <a href="{url}">{url}</a></p>
  <p style="font-size:13px;margin-top:24px">
    Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : votre mot de passe actuel reste inchangé.
  </p>
</div>
"""


def build_reset_password_candidat(
    prenom: str,
    nom: str,
    login: str,
    token: str,
    minutes: int,
    db=None,
    espace: str = "candidat",
) -> tuple:
    """
    Construit (sujet, corps_html, url) de l'email « mot de passe oublié » — à partir du
    template REINITIALISATION_MDP éditable par l'admin s'il existe, sinon du template intégré.
    Séparé de l'envoi pour que l'envoi SMTP (lent) puisse partir en tâche de fond, après
    la réponse HTTP, sans garder la session DB ouverte.
    """
    # espace = "candidat" ou "examinateur" : chaque espace a sa page de réinitialisation
    url = f"{SITE_URL.rstrip('/')}/{espace}/reinitialiser-mot-de-passe?token={token}"
    variables = {"prenom": prenom, "nom": nom, "login": login, "url": url, "minutes": minutes}
    subject, body = _RESET_MDP_SUBJECT, _RESET_MDP_BODY
    if db is not None:
        from app.models.message_type import MessageType
        tpl = db.query(MessageType).filter_by(code="REINITIALISATION_MDP").first()
        if tpl and tpl.sujet and tpl.corps_html:
            subject, body = tpl.sujet, tpl.corps_html
    try:
        return subject.format(**variables), body.format(**variables), url
    except (KeyError, IndexError, ValueError):
        return _RESET_MDP_SUBJECT, _RESET_MDP_BODY.format(**variables), url


def send_reset_password_candidat(to_email: str, login: str, subject: str, body: str, url: str) -> bool:
    """Envoie l'email de réinitialisation construit par build_reset_password_candidat."""
    sent = send_email(to_email, subject, body)
    if not sent and not email_configure():
        # Mode dev uniquement (SMTP non configuré) : le lien est affiché dans la console
        # du backend pour pouvoir tester le parcours sans serveur mail.
        print(f"[email][dev] Lien de réinitialisation pour {login} : {url}", flush=True)
    return sent
