"""
Monitoring de l'activité : qui est connecté, qui fait quoi (onglet Monitoring de l'admin).

Le middleware `JournalActiviteMiddleware` enregistre dans `audit_log` :
  - chaque requête d'écriture (POST/PUT/PATCH/DELETE), réussie ou non, connexions comprises ;
  - au plus une « consultation » (GET) toutes les INTERVALLE_CONSULTATION par personne
    identifiée, ce qui suffit pour savoir qui est en ligne et quand la plateforme est utilisée.
Rien n'est enregistré pour /health (ping du cron) ni pour les requêtes anonymes en lecture.

Certaines actions des admins (affectations, application de gabarit, connexions, suppressions)
donnent aussi une alerte dans la cloche des super-admins (voir categorie_alerte).
L'écriture se fait hors du traitement de la requête : un échec du journal ne bloque jamais
l'utilisateur.
"""
from __future__ import annotations

import asyncio
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple
from urllib.parse import unquote

import jwt
from jwt import PyJWTError as JWTError
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from app.core.auth import ALGORITHM, SECRET_KEY

JOURS_CONSERVATION = 30
INTERVALLE_CONSULTATION = 5 * 60  # secondes entre deux consultations journalisées d'une même personne
CHEMINS_IGNORES = ("/health", "/docs", "/redoc", "/openapi.json", "/favicon.ico")

Acteur = Tuple[str, Optional[int], Optional[str]]  # (type, id, nom)

_derniere_consultation: dict = {}
_verrou = threading.Lock()
_derniere_purge = 0.0


def maintenant_utc() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def signaler_acteur(request: Request, acteur_type: str, acteur_id: int, nom: Optional[str] = None) -> None:
    """À appeler depuis une route de connexion réussie : la requête n'a pas encore de jeton."""
    request.state.acteur = (acteur_type, acteur_id, nom)


def signaler_detail(request: Request, texte: str) -> None:
    """Précise l'action dans le journal (ex. « Gabarit « X » appliqué au 12/06/2026 »)."""
    request.state.detail_action = texte


def identifier_acteur(request: Request) -> Optional[Acteur]:
    signale = getattr(request.state, "acteur", None)
    if signale:
        return signale
    path = request.url.path
    if path.startswith("/admin"):
        # Identité transmise par le proxy Next.js, crue seulement avec la clé d'API admin
        cle = os.getenv("ADMIN_API_KEY")
        if cle and request.headers.get("x-admin-api-key") == cle:
            brut = request.headers.get("x-admin-id")
            nom = unquote(request.headers.get("x-admin-username") or "") or None
            return ("admin", int(brut) if brut and brut.isdigit() else None, nom)
        return None
    auth = request.headers.get("authorization") or ""
    if auth.startswith("Bearer "):
        try:
            payload = jwt.decode(auth.removeprefix("Bearer "), SECRET_KEY, algorithms=[ALGORITHM])
            if payload.get("type") in ("candidat", "examinateur", "surveillant"):
                return (payload["type"], int(payload["sub"]), None)
        except (JWTError, KeyError, ValueError):
            return None
    return None


def _a_journaliser(methode: str, acteur: Optional[Acteur]) -> bool:
    if methode in ("POST", "PUT", "PATCH", "DELETE"):
        return True
    if methode != "GET" or acteur is None:
        return False
    cle = (acteur[0], acteur[1], acteur[2])
    t = time.monotonic()
    with _verrou:
        if t - _derniere_consultation.get(cle, -1e9) < INTERVALLE_CONSULTATION:
            return False
        _derniere_consultation[cle] = t
    return True


# ── Alertes pour les super-admins ─────────────────────────────────────────────

REGROUPEMENT = timedelta(minutes=10)  # même action répétée : une seule ligne « × N »

_AFFECTATIONS = {
    "POST /admin/plannings/{planning_id}/epreuves/affecter-groupe",
    "PATCH /admin/plannings/{planning_id}/epreuves/{epreuve_id}",
    "POST /admin/plannings/{planning_id}/salle-defaults/apply",
    "POST /admin/examinateurs/epreuves/{epreuve_id}/assigner",
    "POST /admin/examinateurs/assign-bulk",
    "POST /admin/planches/epreuves/{epreuve_id}/assigner",
    "DELETE /admin/planches/epreuves/{epreuve_id}/assigner",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/epreuve/{epreuve_id}/assigner",
}
_SUPPRESSIONS_POST = {
    "POST /admin/epreuves/supprimer-triplet",
    "POST /admin/epreuves/supprimer-creneau",
    "POST /admin/candidats/supprimer-selection",
    "POST /admin/examinateurs/supprimer-selection",
    "POST /admin/surveillants/supprimer-selection",
}
# DELETE qui ne sont pas des suppressions (annulation d'une absence)
_DELETE_NON_SUPPRESSION = {
    "DELETE /admin/gestion-candidats/candidat/{candidat_id}/epreuve/{epreuve_id}/marquer-absent",
}
TITRES_ALERTE = {
    "AFFECTATION": "Affectation",
    "GABARIT": "Gabarit appliqué",
    "AUTHENTIFICATION": "Connexion admin",
    "SUPPRESSION": "Suppression",
}


def categorie_alerte(methode: str, route: Optional[str], statut_http: int) -> Optional[str]:
    """Catégorie d'alerte d'une action admin, ou None. Les échecs ne comptent que pour la
    connexion (tentative refusée)."""
    if not route:
        return None
    cle = f"{methode} {route}"
    if cle == "POST /admin/auth/login":
        return "AUTHENTIFICATION"
    if statut_http >= 400:
        return None
    if cle in ("POST /admin/auth/change-password", "POST /admin/auth/reset-password"):
        return "AUTHENTIFICATION"
    if cle == "POST /admin/plannings/{planning_id}/apply-journee-type":
        return "GABARIT"
    if cle in _AFFECTATIONS:
        return "AFFECTATION"
    if cle in _SUPPRESSIONS_POST or (
        methode == "DELETE" and route.startswith("/admin") and cle not in _DELETE_NON_SUPPRESSION
    ):
        return "SUPPRESSION"
    return None


def _alerte(ligne: dict) -> Optional[dict]:
    categorie = categorie_alerte(ligne["methode"], ligne["route"], ligne["statut_http"])
    if not categorie:
        return None
    nom = ligne["acteur_nom"] or "Un admin"
    if categorie == "AUTHENTIFICATION" and ligne["route"] == "/admin/auth/login":
        if ligne["statut_http"] >= 400:
            return dict(titre="Connexion refusée", message=ligne["detail"] or "Tentative de connexion admin refusée",
                        acteur_admin_id=None)
        message = f"Connexion de {nom}"
    else:
        action = ligne["detail"] or libelle_action(ligne["methode"], ligne["route"], ligne["chemin"])
        message = f"{nom} : {action}"
    return dict(titre=TITRES_ALERTE[categorie], message=message[:1000], acteur_admin_id=ligne["acteur_id"])


def _notifier_super_admins(db, alerte: dict, quand: datetime) -> None:
    from app.models.notification_admin import NotificationAdmin
    precedente = (
        db.query(NotificationAdmin)
        .filter(
            NotificationAdmin.type == "ACTIVITE",
            NotificationAdmin.titre == alerte["titre"],
            NotificationAdmin.message == alerte["message"],
            NotificationAdmin.lue_le.is_(None),
            NotificationAdmin.created_at > quand - REGROUPEMENT,
        )
        .order_by(NotificationAdmin.id.desc())
        .first()
    )
    if precedente:
        precedente.nombre = (precedente.nombre or 1) + 1
        precedente.created_at = quand
        return
    db.add(NotificationAdmin(
        created_at=quand, type="ACTIVITE", reservee_super_admin=True, nombre=1, **alerte,
    ))


def _enregistrer(ligne: dict) -> None:
    from app.db.session import SessionLocal
    from app.models.audit_log import AuditLog
    global _derniere_purge
    if SessionLocal is None:
        return
    db = SessionLocal()
    try:
        db.add(AuditLog(**ligne))
        alerte = _alerte(ligne) if ligne["acteur_type"] in ("admin", "anonyme") else None
        if alerte:
            _notifier_super_admins(db, alerte, ligne["created_at"])
        # Purge au plus une fois par jour
        if time.monotonic() - _derniere_purge > 24 * 3600:
            _derniere_purge = time.monotonic()
            db.query(AuditLog).filter(
                AuditLog.created_at < maintenant_utc() - timedelta(days=JOURS_CONSERVATION)
            ).delete(synchronize_session=False)
        db.commit()
    except Exception as e:  # le journal ne doit jamais casser une requête
        db.rollback()
        print(f"[monitoring] journal non enregistré : {e}", flush=True)
    finally:
        db.close()


class JournalActiviteMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if request.method == "OPTIONS" or path == "/" or path.startswith(CHEMINS_IGNORES):
            return await call_next(request)
        debut = time.monotonic()
        response = await call_next(request)
        try:
            acteur = identifier_acteur(request)
            if _a_journaliser(request.method, acteur):
                route = request.scope.get("route")
                ligne = dict(
                    created_at=maintenant_utc(),
                    acteur_type=acteur[0] if acteur else "anonyme",
                    acteur_id=acteur[1] if acteur else None,
                    acteur_nom=(acteur[2] or None)[:200] if acteur and acteur[2] else None,
                    methode=request.method,
                    route=getattr(route, "path", None),
                    chemin=path[:500],
                    statut_http=response.status_code,
                    duree_ms=int((time.monotonic() - debut) * 1000),
                    detail=(getattr(request.state, "detail_action", None) or "")[:300] or None,
                )
                asyncio.get_running_loop().run_in_executor(None, _enregistrer, ligne)
        except Exception as e:
            print(f"[monitoring] {e}", flush=True)
        return response


# ── Libellés lisibles des actions ─────────────────────────────────────────────

_LIBELLES = {
    "POST /admin/auth/login": "Connexion",
    "POST /portal/login": "Connexion",
    "POST /examinateur/login": "Connexion",
    "POST /surveillant/login": "Connexion",
    "POST /admin/auth/change-password": "Changement de mot de passe",
    "POST /portal/me/change-password": "Changement de mot de passe",
    "POST /examinateur/me/change-password": "Changement de mot de passe",
    "POST /surveillant/me/change-password": "Changement de mot de passe",
    "POST /admin/auth/forgot-password": "Mot de passe oublié",
    "POST /portal/forgot-password": "Mot de passe oublié",
    "POST /examinateur/forgot-password": "Mot de passe oublié",
    "POST /surveillant/forgot-password": "Mot de passe oublié",
    "POST /admin/auth/reset-password": "Réinitialisation du mot de passe",
    "POST /portal/reset-password": "Réinitialisation du mot de passe",
    "POST /examinateur/reset-password": "Réinitialisation du mot de passe",
    "POST /surveillant/reset-password": "Réinitialisation du mot de passe",
    # Planning
    "POST /admin/plannings/": "Création d'un planning",
    "PUT /admin/plannings/{planning_id}": "Modification d'un planning",
    "DELETE /admin/plannings/{planning_id}": "Suppression d'un planning",
    "POST /admin/plannings/{planning_id}/apply-journee-type": "Application d'une journée type",
    "DELETE /admin/plannings/{planning_id}/day": "Suppression d'une journée du planning",
    "POST /admin/plannings/{planning_id}/statut": "Changement de statut du planning",
    "PUT /admin/plannings/{planning_id}/salle-defaults": "Salles par défaut",
    "POST /admin/plannings/{planning_id}/salle-defaults/apply": "Application des salles par défaut",
    "PATCH /admin/plannings/{planning_id}/epreuves/{epreuve_id}": "Modification d'une épreuve",
    "POST /admin/plannings/{planning_id}/epreuves/affecter-groupe": "Affectation groupée (salles, surveillants)",
    "POST /admin/demi-journees/{dj_id}/generate": "Génération d'une demi-journée",
    "DELETE /admin/demi-journees/{dj_id}": "Suppression d'une demi-journée",
    "POST /admin/epreuves/dupliquer-triplet": "Ajout d'un triplet",
    "POST /admin/epreuves/supprimer-triplet": "Suppression d'un triplet",
    "POST /admin/epreuves/supprimer-creneau": "Suppression d'un créneau",
    "PUT /admin/epreuves/{epreuve_id}": "Modification d'une épreuve",
    "DELETE /admin/epreuves/{epreuve_id}": "Suppression d'une épreuve",
    # Journées types
    "POST /admin/journee-types/": "Création d'une journée type",
    "PUT /admin/journee-types/{jt_id}": "Modification d'une journée type",
    "DELETE /admin/journee-types/{jt_id}": "Suppression d'une journée type",
    "POST /admin/journee-types/{jt_id}/blocs": "Ajout d'un bloc de journée type",
    "PUT /admin/journee-types/blocs/{bloc_id}": "Modification d'un bloc de journée type",
    "DELETE /admin/journee-types/blocs/{bloc_id}": "Suppression d'un bloc de journée type",
    # Candidats et inscriptions
    "POST /admin/candidats/": "Création d'un candidat",
    "PUT /admin/candidats/{candidat_id}": "Modification d'un candidat",
    "DELETE /admin/candidats/{candidat_id}": "Suppression d'un candidat",
    "DELETE /admin/candidats/planning/{planning_id}/all": "Suppression de tous les candidats",
    "POST /admin/candidats/supprimer-selection": "Suppression de candidats (sélection)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/inscrire": "Inscription d'un candidat (admin)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/inscrire-direct": "Inscription d'un candidat (admin)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/desinscrire": "Désinscription d'un candidat (admin)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/desinscrire-prereserver": "Désinscription + préréservation (admin)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/casser-triplet": "Triplet cassé (admin)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/epreuve/{epreuve_id}/assigner": "Épreuve assignée (admin)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/epreuve/{epreuve_id}/retirer": "Épreuve retirée (admin)",
    "POST /admin/gestion-candidats/candidat/{candidat_id}/epreuve/{epreuve_id}/marquer-absent": "Candidat marqué absent",
    "DELETE /admin/gestion-candidats/candidat/{candidat_id}/epreuve/{epreuve_id}/marquer-absent": "Absence annulée",
    "PUT /admin/gestion-candidats/candidat/{candidat_id}/commentaire": "Commentaire candidat",
    "POST /admin/gestion-candidats/{planning_id}/triplets/prereserver": "Préréservation de triplets",
    "POST /admin/gestion-candidats/{planning_id}/triplets/liberer": "Libération de triplets",
    "POST /admin/gestion-candidats/{planning_id}/liste-attente/prevenir": "Liste d'attente prévenue",
    "POST /portal/inscription": "Inscription (candidat)",
    "POST /portal/me/inscriptions": "Inscription (candidat)",
    "DELETE /portal/inscription/{epreuve_id}": "Désinscription (candidat)",
    "DELETE /portal/me/inscriptions/{inscription_id}": "Désinscription (candidat)",
    "PUT /portal/me/liste-attente": "Liste d'attente (candidat)",
    # Imports
    "POST /admin/excel/plannings/{planning_id}/candidats/import": "Import de candidats",
    "POST /admin/excel/plannings/{planning_id}/candidats/import-complet": "Import de candidats",
    "POST /admin/excel/plannings/{planning_id}/examinateurs/import": "Import d'examinateurs",
    "POST /admin/excel/plannings/{planning_id}/import": "Import Excel du planning",
    "POST /admin/excel/etablissements/import": "Import d'établissements",
    # Examinateurs, surveillants, notes
    "POST /admin/examinateurs/": "Création d'un examinateur",
    "PUT /admin/examinateurs/{examinateur_id}": "Modification d'un examinateur",
    "DELETE /admin/examinateurs/{examinateur_id}": "Suppression d'un examinateur",
    "POST /admin/examinateurs/supprimer-selection": "Suppression d'examinateurs (sélection)",
    "POST /admin/examinateurs/assign-bulk": "Affectation d'examinateurs",
    "POST /admin/examinateurs/epreuves/{epreuve_id}/assigner": "Affectation d'un examinateur",
    "POST /admin/surveillants/": "Création d'un surveillant",
    "PUT /admin/surveillants/{surveillant_id}": "Modification d'un surveillant",
    "DELETE /admin/surveillants/{surveillant_id}": "Suppression d'un surveillant",
    "POST /admin/surveillants/supprimer-selection": "Suppression de surveillants (sélection)",
    "POST /admin/surveillants/{surveillant_id}/envoyer-identifiants": "Envoi d'identifiants à un surveillant",
    "POST /surveillant/me/epreuves/{epreuve_id}/marquer-absent": "Candidat marqué absent (surveillant)",
    "DELETE /surveillant/me/epreuves/{epreuve_id}/marquer-absent": "Absence annulée (surveillant)",
    "POST /examinateur/me/epreuves/{epreuve_id}/noter": "Saisie d'une note (examinateur)",
    "POST /admin/notes/saisir": "Saisie d'une note",
    "POST /admin/notes/publier-tout": "Publication des notes",
    "POST /admin/notes/publier-bulk": "Publication des notes",
    "POST /admin/notes/{note_id}/publier": "Publication d'une note",
    "POST /admin/notes/{note_id}/valider": "Validation d'une note",
    "PATCH /admin/notes/{note_id}/harmoniser": "Harmonisation d'une note",
    # Comptes et paramétrages
    "POST /admin/comptes/": "Création d'un compte admin",
    "PATCH /admin/comptes/{admin_id}": "Modification d'un compte admin",
    "DELETE /admin/comptes/{admin_id}": "Suppression d'un compte admin",
    "PUT /admin/parametrages/message-types/{code}": "Modification d'un message-type",
    "POST /admin/planches/upload": "Ajout de planches",
    "POST /admin/planches/epreuves/{epreuve_id}/assigner": "Planche assignée",
    "DELETE /admin/planches/epreuves/{epreuve_id}/assigner": "Planche retirée d'une épreuve",
    "DELETE /admin/planches/{planche_id}": "Suppression d'une planche",
    "PATCH /admin/planches/{planche_id}": "Modification d'une planche",
    "POST /admin/planches/batch-cartouche": "Téléchargement de cartouches",
    # Planning (compléments)
    "POST /admin/plannings/{planning_id}/numeroter-triplets": "Numérotation des triplets",
    "POST /admin/plannings/{planning_id}/sessions": "Création d'une session",
    "POST /admin/plannings/{planning_id}/import": "Import Excel du planning",
    "POST /admin/demi-journees/": "Création d'une demi-journée",
    "PUT /admin/demi-journees/{dj_id}": "Modification d'une demi-journée",
    "POST /admin/epreuves/": "Création d'une épreuve",
    "POST /admin/epreuves/{epreuve_id}/liberer-hors-inscription": "Libération d'une épreuve",
    "POST /admin/epreuves/swap-rows": "Échange de deux triplets",
    # Identifiants et rappels
    "POST /admin/candidats/{candidat_id}/envoyer-identifiants": "Envoi d'identifiants à un candidat",
    "POST /admin/examinateurs/{examinateur_id}/envoyer-identifiants": "Envoi d'identifiants à un examinateur",
    "POST /admin/parametrages/candidats/reset-password-by-email": "Réinitialisation du mot de passe d'un candidat",
    "POST /examinateur/code-perdu": "Code perdu (examinateur)",
    "POST /admin/gestion-candidats/rappel": "Envoi d'un rappel J-1",
    "POST /admin/gestion-candidats/{planning_id}/journee/ouvrir": "Ouverture d'une journée",
    # Examinateurs (compléments)
    "PATCH /admin/examinateurs/{examinateur_id}/plannings/{planning_id}": "Examinateur actif / inactif sur le planning",
    "POST /admin/examinateurs/desaffecter-bulk": "Retrait d'examinateurs",
    "POST /admin/examinateurs/{examinateur_id}/remplacer": "Remplacement d'un examinateur",
    "POST /admin/examinateurs/{examinateur_id}/indisponibilites": "Ajout d'une indisponibilité",
    "PUT /admin/examinateurs/{examinateur_id}/indisponibilites/{indispo_id}": "Modification d'une indisponibilité",
    "DELETE /admin/examinateurs/{examinateur_id}/indisponibilites/{indispo_id}": "Suppression d'une indisponibilité",
    # Surveillants (compléments)
    "POST /admin/surveillants/import": "Import de surveillants",
    "POST /admin/surveillants/export-pdf": "Export PDF des surveillants",
    "PATCH /admin/surveillants/{surveillant_id}/plannings/{planning_id}": "Surveillant actif / inactif sur le planning",
    "PATCH /admin/surveillants/{surveillant_id}/actif": "Surveillant activé / désactivé",
    "POST /surveillant/me/changements/vu": "Changements vus (surveillant)",
    "POST /surveillant/me/epreuves/{epreuve_id}/marquer-present": "Candidat marqué présent (surveillant)",
    "DELETE /surveillant/me/epreuves/{epreuve_id}/marquer-present": "Présence annulée (surveillant)",
    "PUT /surveillant/me/epreuves/{epreuve_id}/incident": "Incident signalé (surveillant)",
    "POST /surveillant/me/probleme": "Problème signalé (surveillant)",
    # Paramétrages
    "POST /admin/parametrages/matieres/": "Création d'une matière",
    "PATCH /admin/parametrages/matieres/{matiere_id}": "Modification d'une matière",
    "DELETE /admin/parametrages/matieres/{matiere_id}": "Suppression d'une matière",
    "POST /admin/parametrages/salles/": "Création d'une salle",
    "PATCH /admin/parametrages/salles/{salle_id}": "Modification d'une salle",
    "DELETE /admin/parametrages/salles/{salle_id}": "Suppression d'une salle",
    "POST /admin/parametrages/etablissements/": "Création d'un établissement",
    "DELETE /admin/parametrages/etablissements/{etablissement_id}": "Suppression d'un établissement",
    "POST /admin/notes/{note_id}/depublier": "Note dépubliée",
    # Notifications
    "POST /admin/notifications/{notification_id}/lue": "Notification lue",
    "POST /admin/notifications/tout-lu": "Notifications toutes lues",
}

# Envois sans effet sur les données (lecture d'une notification, téléchargement) : rangés avec
# les consultations dans le journal, donc masqués tant qu'on ne demande pas les consultations
ROUTES_CONSULTATION_POST = (
    "/admin/notifications/{notification_id}/lue",
    "/admin/notifications/tout-lu",
    "/admin/planches/batch-cartouche",
    "/admin/surveillants/export-pdf",
    "/surveillant/me/changements/vu",
)

_GENERIQUES = [
    (re.compile(r"^/admin/parametrages"), "Paramétrages"),
    (re.compile(r"^/admin/planches"), "Planches"),
    (re.compile(r"^/admin/examinateurs"), "Examinateurs"),
    (re.compile(r"^/admin/surveillants"), "Surveillants"),
    (re.compile(r"^/admin/epreuves"), "Épreuves"),
    (re.compile(r"^/admin/notes"), "Notes"),
]
_VERBES = {"POST": "action", "PUT": "modification", "PATCH": "modification", "DELETE": "suppression"}


def libelle_action(methode: str, route: Optional[str], chemin: str) -> str:
    if methode == "GET":
        return "Consultation"
    if route and f"{methode} {route}" in _LIBELLES:
        return _LIBELLES[f"{methode} {route}"]
    for motif, domaine in _GENERIQUES:
        if motif.search(route or chemin):
            return f"{domaine} : {_VERBES.get(methode, methode.lower())}"
    return f"{methode} {route or chemin}"
