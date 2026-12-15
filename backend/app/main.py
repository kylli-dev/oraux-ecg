from pathlib import Path
from dotenv import load_dotenv
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

import os
from contextlib import asynccontextmanager
from typing import Optional
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.db.base import Base
from app.db.session import engine, SessionLocal

# Force l'import de tous les modèles avant create_all
from app.models import (  # noqa: F401
    Planning,
    DemiJournee,
    Candidat,
    Examinateur,
    Epreuve,
    JourneeType,
    JourneeTypeBloc,
    Inscription,
    InscriptionEpreuve,
    ListeAttente,
    Note,
    MessageType,
    Matiere,
    Salle,
    ExaminateurIndisponibilite,
    ExaminateurPlanning,  # noqa: F401
    Surveillant,  # noqa: F401
    SurveillantPlanning,  # noqa: F401
    Planche,  # noqa: F401
    Etablissement,  # noqa: F401
    Admin,  # noqa: F401
    AuditLog,  # noqa: F401
    NotificationAdmin,  # noqa: F401
)

from app.api.plannings import router as plannings_router
from app.api.demi_journees import router as demi_journees_router
from app.api.journee_types import router as journee_types_router
from app.api.epreuves import router as epreuves_router
from app.api.candidats import router as candidats_router
from app.api.examinateurs import router as examinateurs_router
from app.api.portal import router as portal_router
from app.api.examinateur_portal import router as examinateur_portal_router
from app.api.conflits import router as conflits_router
from app.api.parametrages import router as parametrages_router
from app.api.notes import router as notes_router
from app.api.excel import router as excel_router
from app.api.gestion_candidats import router as gestion_candidats_router
from app.api.surveillants import router as surveillants_router
from app.api.surveillant_portal import router as surveillant_portal_router
from app.api.planches import router as planches_router
from app.api.admin_auth import router as admin_auth_router
from app.api.admins import router as admins_router
from app.api.monitoring import router as monitoring_router
from app.api.notifications import router as notifications_router
from app.api.recherche import router as recherche_router
from app.services.monitoring import JournalActiviteMiddleware

@asynccontextmanager
async def _cycle_de_vie(_app):
    # Initialisation de la base en arrière-plan : le serveur répond tout de suite (Render
    # attend /health), les migrations et l'amorçage se font pendant ce temps
    if engine is not None:
        import threading
        threading.Thread(target=_init_db, daemon=True).start()
        # Emails RAPPEL J-2 / J-1 (7 h, heure de Paris) : vérification toutes les 10 min
        from app.services.rappels import demarrer_boucle_rappels
        demarrer_boucle_rappels()
        # Emails de changement de salle / horaire (dernière minute), regroupés
        from app.services.changements import demarrer_boucle_changements
        demarrer_boucle_changements()
    yield


app = FastAPI(title="Oraux Platform", lifespan=_cycle_de_vie)

# Journal d'activité (onglet Monitoring) — ajouté avant CORS, donc exécuté à l'intérieur
app.add_middleware(JournalActiviteMiddleware)


class EntetesSecuriteMiddleware:
    """En-têtes de protection sur toutes les réponses de l'API (ASGI pur : compatible avec
    les réponses en flux, ZIP et PDF). L'API ne sert pas de pages : rien à afficher en cadre."""
    ENTETES = [
        (b"x-content-type-options", b"nosniff"),
        (b"x-frame-options", b"DENY"),
        (b"referrer-policy", b"no-referrer"),
    ]

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def envoyer(message):
            if message["type"] == "http.response.start":
                presents = {k.lower() for k, _ in message.get("headers", [])}
                message["headers"] = list(message.get("headers", [])) + [
                    (k, v) for k, v in self.ENTETES if k not in presents
                ]
            await send(message)

        await self.app(scope, receive, envoyer)


app.add_middleware(EntetesSecuriteMiddleware)


def _memoire_mo() -> Optional[float]:
    """Mémoire réellement occupée par le processus (RSS), en Mo — Linux (Render) seulement."""
    try:
        with open("/proc/self/statm") as f:
            return int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE") / 1_048_576
    except (OSError, ValueError, AttributeError):
        return None


class SuiviMemoireMiddleware:
    """Repère la requête qui fait exploser la mémoire (Render coupe le serveur au-delà de
    512 Mo : « Ran out of memory »). Écrit dans les journaux Render chaque requête qui fait
    grossir la mémoire de plus de SEUIL_HAUSSE Mo, ou après laquelle elle dépasse
    SEUIL_ALERTE Mo. Plusieurs requêtes simultanées peuvent se partager une hausse : la
    ligne donne aussi le nombre de requêtes en cours."""
    SEUIL_HAUSSE = 20
    SEUIL_ALERTE = 350

    def __init__(self, app):
        self.app = app
        self.en_cours = 0
        self.actif = _memoire_mo() is not None

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not self.actif:
            return await self.app(scope, receive, send)
        avant = _memoire_mo() or 0.0
        self.en_cours += 1
        statut = {"code": 0}

        async def envoyer(message):
            if message["type"] == "http.response.start":
                statut["code"] = message.get("status", 0)
            await send(message)

        try:
            await self.app(scope, receive, envoyer)
        finally:
            simultanees = self.en_cours
            self.en_cours -= 1
            apres = _memoire_mo() or 0.0
            if apres - avant >= self.SEUIL_HAUSSE or apres >= self.SEUIL_ALERTE:
                chemin = scope.get("path", "")
                qs = scope.get("query_string", b"").decode(errors="replace")
                print(
                    f"[mémoire] {scope.get('method')} {chemin}{'?' + qs if qs else ''} -> {statut['code']} : "
                    f"{avant:.0f} Mo -> {apres:.0f} Mo ({apres - avant:+.0f} Mo), "
                    f"{simultanees} requête(s) en cours",
                    flush=True,
                )


app.add_middleware(SuiviMemoireMiddleware)


class DelestageMiddleware:
    """Refuse tout de suite (503 « surcharge ») les requêtes au-delà de MAX_EN_COURS en cours.

    Panne du 2026-12-09 : des lectures lentes (> 8 s) étaient coupées par le relais Vercel
    puis renvoyées par l'écran admin toutes les quelques secondes, sans que le serveur
    abandonne les précédentes. Les requêtes se sont empilées (1 600 en cours), toutes en
    attente d'une des 15 connexions à la base, et même /health ne répondait plus. Une
    réponse immédiate garde le serveur disponible ; l'écran affiche l'erreur sans réessayer
    (pas de code backend_waking_up). /health et / ne sont jamais refusés.
    """
    MAX_EN_COURS = int(os.getenv("MAX_REQUETES_SIMULTANEES", "40"))
    EXEMPTES = {"/health", "/"}

    def __init__(self, app):
        self.app = app
        self.en_cours = 0

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") in self.EXEMPTES:
            return await self.app(scope, receive, send)
        if self.en_cours >= self.MAX_EN_COURS:
            print(f"[délestage] {scope.get('method')} {scope.get('path')} refusée : {self.en_cours} requêtes en cours", flush=True)
            corps = b'{"detail":"Le serveur est surcharg\\u00e9, r\\u00e9essayez dans quelques secondes.","code":"surcharge"}'
            await send({
                "type": "http.response.start",
                "status": 503,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(corps)).encode()), (b"retry-after", b"5")],
            })
            await send({"type": "http.response.body", "body": corps})
            return
        self.en_cours += 1
        try:
            await self.app(scope, receive, send)
        finally:
            self.en_cours -= 1


# Ajouté en dernier : s'exécute en premier, avant tout autre traitement de la requête
app.add_middleware(DelestageMiddleware)

_extra_origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://localhost:3001",
        "http://localhost:3002",
        "https://oraux-tau.vercel.app",
        *_extra_origins,
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(plannings_router)
app.include_router(demi_journees_router)
app.include_router(journee_types_router)
app.include_router(epreuves_router)
app.include_router(candidats_router)
app.include_router(examinateurs_router)
app.include_router(portal_router)
app.include_router(examinateur_portal_router)
app.include_router(conflits_router)
app.include_router(parametrages_router)
app.include_router(notes_router)
app.include_router(excel_router)
app.include_router(gestion_candidats_router)
app.include_router(surveillants_router)
app.include_router(surveillant_portal_router)
app.include_router(planches_router)
app.include_router(admin_auth_router)
app.include_router(admins_router)
app.include_router(monitoring_router)
app.include_router(notifications_router)
app.include_router(recherche_router)


@app.api_route("/", methods=["GET", "HEAD"])
def root():
    return {"service": "oraux-ecg", "status": "ok"}


# async : répond depuis la boucle principale, même quand toutes les tâches de fond sont
# occupées (sinon /health attendait derrière les requêtes bloquées sur la base)
@app.api_route("/health", methods=["GET", "HEAD"])
async def health():
    return {"status": "ok"}


def _run_migrations():
    """Ajoute les colonnes manquantes sans casser les données existantes."""
    migrations = [
        "ALTER TABLE journee_type ADD COLUMN preparation_defaut_minutes INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE journee_type_bloc ADD COLUMN preparation_minutes INTEGER",
        "ALTER TABLE journee_type_bloc ADD COLUMN salles_par_matiere INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE epreuve ADD COLUMN preparation_minutes INTEGER",
        "ALTER TABLE examinateur ADD COLUMN actif INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE examinateur ALTER COLUMN actif DROP DEFAULT",
        "ALTER TABLE examinateur ALTER COLUMN actif TYPE BOOLEAN USING actif::boolean",
        "ALTER TABLE examinateur ALTER COLUMN actif SET DEFAULT TRUE",
        "ALTER TABLE examinateur ADD COLUMN etablissement VARCHAR(200)",
        "ALTER TABLE examinateur ADD COLUMN telephone VARCHAR(30)",
        "ALTER TABLE examinateur ADD COLUMN commentaire VARCHAR(1000)",
        # Candidat — champs import complet
        "ALTER TABLE candidat ADD COLUMN code_candidat VARCHAR(50)",
        "ALTER TABLE candidat ADD COLUMN numero_ine VARCHAR(20)",
        "ALTER TABLE candidat ADD COLUMN civilite VARCHAR(10)",
        "ALTER TABLE candidat ADD COLUMN date_naissance VARCHAR(20)",
        "ALTER TABLE candidat ADD COLUMN tel_portable VARCHAR(30)",
        "ALTER TABLE candidat ADD COLUMN qualite VARCHAR(50)",
        "ALTER TABLE candidat ADD COLUMN handicape INTEGER",
        # Fix type mismatch: PostgreSQL needs BOOLEAN not INTEGER for handicape
        "ALTER TABLE candidat ALTER COLUMN handicape TYPE BOOLEAN USING handicape::boolean",
        "ALTER TABLE candidat ADD COLUMN cp VARCHAR(10)",
        "ALTER TABLE candidat ADD COLUMN ville VARCHAR(100)",
        "ALTER TABLE candidat ADD COLUMN libelle_pays VARCHAR(100)",
        "ALTER TABLE candidat ADD COLUMN classe VARCHAR(50)",
        "ALTER TABLE candidat ADD COLUMN etablissement VARCHAR(200)",
        "ALTER TABLE candidat ADD COLUMN ville_etablissement VARCHAR(100)",
        "ALTER TABLE candidat ADD COLUMN departement_etablissement VARCHAR(100)",
        # Salles sur épreuve
        "ALTER TABLE epreuve ADD COLUMN salle_id INTEGER REFERENCES salle(id) ON DELETE SET NULL",
        "ALTER TABLE epreuve ADD COLUMN salle_preparation_id INTEGER REFERENCES salle(id) ON DELETE SET NULL",
        # Second examiner slot
        "ALTER TABLE epreuve ADD COLUMN examinateur2_id INTEGER REFERENCES examinateur(id) ON DELETE SET NULL",
        # Planche (sujet PDF) assignée à une épreuve
        "ALTER TABLE epreuve ADD COLUMN planche_id INTEGER REFERENCES planche(id) ON DELETE SET NULL",
        # Note harmonisée + commentaire
        "ALTER TABLE note ADD COLUMN note_harmonisee DOUBLE PRECISION",
        "ALTER TABLE note ADD COLUMN commentaire VARCHAR(500)",
        # Disposition personnalisée des triplets dans la vue matricielle
        "ALTER TABLE journee_type_bloc ADD COLUMN custom_matrix_json TEXT",
        # Paramètres comportementaux du planning
        "ALTER TABLE planning ADD COLUMN envoyer_convocations BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE planning ADD COLUMN interdire_modification_candidat BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE planning ADD COLUMN interdire_changement_creneau BOOLEAN NOT NULL DEFAULT FALSE",
        # code_uai et code_acces sur examinateur et candidat
        "ALTER TABLE examinateur ADD COLUMN code_uai VARCHAR(20)",
        "ALTER TABLE examinateur ADD COLUMN code_acces VARCHAR(20)",
        "ALTER TABLE candidat ADD COLUMN code_uai VARCHAR(20)",
        "ALTER TABLE candidat ADD COLUMN code_acces VARCHAR(20)",
        "ALTER TABLE candidat ADD COLUMN profil VARCHAR(10)",
        # surveillant_id sur epreuve
        "ALTER TABLE epreuve ADD COLUMN surveillant_id INTEGER REFERENCES surveillant(id) ON DELETE SET NULL",
        # heure_previs sur planning
        "ALTER TABLE planning ADD COLUMN heure_previs TIME",
        # bonus_slots sur journee_type_bloc
        "ALTER TABLE journee_type_bloc ADD COLUMN bonus_slots INTEGER NOT NULL DEFAULT 0",
        # Examinateurs globaux : table de liaison examinateur ↔ planning
        "CREATE TABLE IF NOT EXISTS examinateur_planning (id SERIAL PRIMARY KEY, examinateur_id INTEGER NOT NULL REFERENCES examinateur(id) ON DELETE CASCADE, planning_id INTEGER NOT NULL REFERENCES planning(id) ON DELETE CASCADE, actif BOOLEAN NOT NULL DEFAULT TRUE, CONSTRAINT uq_ex_planning UNIQUE (examinateur_id, planning_id))",
        "INSERT INTO examinateur_planning (examinateur_id, planning_id, actif) SELECT id, planning_id, COALESCE(actif, TRUE) FROM examinateur WHERE planning_id IS NOT NULL ON CONFLICT (examinateur_id, planning_id) DO NOTHING",
        "ALTER TABLE examinateur DROP CONSTRAINT IF EXISTS examinateur_planning_id_fkey",
        "ALTER TABLE examinateur ALTER COLUMN planning_id DROP NOT NULL",
        "ALTER TABLE examinateur DROP COLUMN IF EXISTS planning_id",
        # Surveillants globaux : table de liaison surveillant ↔ planning
        "CREATE TABLE IF NOT EXISTS surveillant_planning (id SERIAL PRIMARY KEY, surveillant_id INTEGER NOT NULL REFERENCES surveillant(id) ON DELETE CASCADE, planning_id INTEGER NOT NULL REFERENCES planning(id) ON DELETE CASCADE, actif BOOLEAN NOT NULL DEFAULT TRUE, CONSTRAINT uq_surv_planning UNIQUE (surveillant_id, planning_id))",
        "INSERT INTO surveillant_planning (surveillant_id, planning_id, actif) SELECT id, planning_id, COALESCE(actif, TRUE) FROM surveillant WHERE planning_id IS NOT NULL ON CONFLICT (surveillant_id, planning_id) DO NOTHING",
        "ALTER TABLE surveillant DROP CONSTRAINT IF EXISTS surveillant_planning_id_fkey",
        "ALTER TABLE surveillant ALTER COLUMN planning_id DROP NOT NULL",
        "ALTER TABLE surveillant DROP COLUMN IF EXISTS planning_id",
        # Planches : stockage des bytes PDF en base (plus de fichiers locaux)
        "ALTER TABLE planche ADD COLUMN fichier_data BYTEA",
        # Table des établissements (code UAI + nom)
        "CREATE TABLE IF NOT EXISTS etablissement (id SERIAL PRIMARY KEY, code_uai VARCHAR(20) NOT NULL, nom VARCHAR(200) NOT NULL, ville VARCHAR(100), departement VARCHAR(100), academie VARCHAR(100), CONSTRAINT uq_etablissement_code_uai UNIQUE (code_uai))",
        # Rôle sur les comptes admin (admin / super_admin)
        "ALTER TABLE admin_user ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'admin'",
        # Changement de mot de passe obligatoire à la prochaine connexion
        "ALTER TABLE admin_user ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT TRUE",
        # Nature explicite (MATIN/APRES_MIDI) d'un bloc de gabarit — NULL = déduite de l'heure
        "ALTER TABLE journee_type_bloc ADD COLUMN type_demi_journee VARCHAR(20)",
        # Deuxième surveillant par salle (en plus du premier)
        "ALTER TABLE epreuve ADD COLUMN surveillant2_id INTEGER REFERENCES surveillant(id) ON DELETE SET NULL",
        "ALTER TABLE planning_matiere_salle_defaut ADD COLUMN surveillant2_id INTEGER REFERENCES surveillant(id) ON DELETE SET NULL",
        # Validation explicite d'un doublon de salle par l'admin (jamais automatique)
        "ALTER TABLE epreuve ADD COLUMN salle_verifiee BOOLEAN NOT NULL DEFAULT FALSE",
        # Examinateur : mot de passe + « mot de passe oublié » (comme l'espace candidat)
        "ALTER TABLE examinateur ADD COLUMN password_hash VARCHAR(255)",
        "ALTER TABLE examinateur ADD COLUMN reset_token VARCHAR(100)",
        "ALTER TABLE examinateur ADD COLUMN reset_token_expires_at TIMESTAMP WITH TIME ZONE",
        # Surveillant : « mot de passe oublié »
        "ALTER TABLE surveillant ADD COLUMN reset_token VARCHAR(100)",
        "ALTER TABLE surveillant ADD COLUMN reset_token_expires_at TIMESTAMP WITH TIME ZONE",
        # Admin : email + « mot de passe oublié »
        "ALTER TABLE admin_user ADD COLUMN email VARCHAR(255)",
        "ALTER TABLE admin_user ADD COLUMN reset_token VARCHAR(100)",
        "ALTER TABLE admin_user ADD COLUMN reset_token_expires_at TIMESTAMP WITH TIME ZONE",
        # Planche : couleur choisie par l'admin (NULL = couleur automatique)
        "ALTER TABLE planche ADD COLUMN couleur VARCHAR(7)",
        # Numéro de triplet issu de la matrice de la journée type
        "ALTER TABLE epreuve ADD COLUMN triplet_num INTEGER",
        # Commentaire libre des admins sur la fiche candidat
        "ALTER TABLE candidat ADD COLUMN commentaire VARCHAR(2000)",
        # Gabarit appliqué à chaque demi-journée
        "ALTER TABLE demi_journee ADD COLUMN journee_type_id INTEGER REFERENCES journee_type(id) ON DELETE SET NULL",
        "ALTER TABLE demi_journee ADD COLUMN journee_type_nom VARCHAR(255)",
        "ALTER TABLE demi_journee ADD COLUMN gabarit_applique_le TIMESTAMP",
        "ALTER TABLE epreuve ADD COLUMN presence_le TIMESTAMP",
        "ALTER TABLE epreuve ADD COLUMN incident TEXT",
        "ALTER TABLE epreuve ADD COLUMN incident_le TIMESTAMP",
        "ALTER TABLE epreuve ADD COLUMN incident_par VARCHAR(150)",
        "ALTER TABLE surveillant ADD COLUMN affectations_vues TEXT",
        # Mot de passe provisoire (généré par l'admin) : changement obligatoire à la 1re connexion
        "ALTER TABLE candidat ADD COLUMN mot_de_passe_provisoire BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE examinateur ADD COLUMN mot_de_passe_provisoire BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE surveillant ADD COLUMN mot_de_passe_provisoire BOOLEAN NOT NULL DEFAULT FALSE",
        # Matière : planche obligatoire ou non pour ouvrir ses créneaux aux candidats
        "ALTER TABLE matiere ADD COLUMN planche_requise BOOLEAN NOT NULL DEFAULT TRUE",
        # Fin de validité (24 h) du mot de passe provisoire — vide = compte antérieur, sans limite
        "ALTER TABLE candidat ADD COLUMN mot_de_passe_provisoire_expire_le TIMESTAMP WITH TIME ZONE",
        "ALTER TABLE examinateur ADD COLUMN mot_de_passe_provisoire_expire_le TIMESTAMP WITH TIME ZONE",
        "ALTER TABLE surveillant ADD COLUMN mot_de_passe_provisoire_expire_le TIMESTAMP WITH TIME ZONE",
        "ALTER TABLE message_type ADD COLUMN enregistre_le TIMESTAMP WITH TIME ZONE",
        # Monitoring : précision lisible de l'action (ex. gabarit appliqué et date)
        "ALTER TABLE audit_log ADD COLUMN detail VARCHAR(300)",
        # Notifications : alertes d'activité réservées aux super-admins
        "ALTER TABLE notification_admin ADD COLUMN reservee_super_admin BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE notification_admin ADD COLUMN acteur_admin_id INTEGER",
        "ALTER TABLE notification_admin ADD COLUMN nombre INTEGER NOT NULL DEFAULT 1",
        # Fermeture automatique du planning N jours après la date de fin (vide = jamais)
        "ALTER TABLE planning ADD COLUMN delai_fermeture_jours INTEGER",
        # Ouverture des créneaux aux candidats avant affectation complète (option de test)
        "ALTER TABLE planning ADD COLUMN exigence_publication VARCHAR(20) NOT NULL DEFAULT 'COMPLETE'",
        # Traçabilité des notes : qui a saisi / validé, et quand
        "ALTER TABLE note ADD COLUMN saisie_par VARCHAR(150)",
        "ALTER TABLE note ADD COLUMN saisie_le TIMESTAMP",
        "ALTER TABLE note ADD COLUMN validee_par VARCHAR(150)",
        "ALTER TABLE note ADD COLUMN validee_le TIMESTAMP",
        # Planche rattachée à un planning
        "ALTER TABLE planche ADD COLUMN planning_id INTEGER REFERENCES planning(id) ON DELETE SET NULL",
        # Salles par défaut par jury (journées dédoublées) : une ligne par (matière, jury)
        "ALTER TABLE planning_matiere_salle_defaut ADD COLUMN jury INTEGER NOT NULL DEFAULT 1",
        "ALTER TABLE planning_matiere_salle_defaut DROP CONSTRAINT IF EXISTS uq_planning_matiere_salle",
        "ALTER TABLE planning_matiere_salle_defaut ADD CONSTRAINT uq_planning_matiere_jury UNIQUE (planning_id, matiere, jury)",
    ]
    with engine.connect() as conn:
        for sql in migrations:
            try:
                conn.execute(text(sql))
                conn.commit()
            except Exception:
                conn.rollback()
    _sqlite_salle_defaut_par_jury()


def _sqlite_salle_defaut_par_jury():
    """Base locale SQLite : une contrainte d'unicité ne se supprime pas, donc l'ancienne
    (planning, matière) empêcherait d'enregistrer le jury #2. On reconstruit la table avec la
    nouvelle contrainte (planning, matière, jury) en gardant les lignes."""
    if engine.dialect.name != "sqlite":
        return
    from app.models.planning_salle_defaut import PlanningMatiereSalleDefaut
    with engine.begin() as conn:
        ddl = conn.execute(text(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='planning_matiere_salle_defaut'"
        )).scalar() or ""
        if "uq_planning_matiere_salle" not in ddl:
            return
        conn.execute(text("ALTER TABLE planning_matiere_salle_defaut RENAME TO _ancien_salle_defaut"))
        PlanningMatiereSalleDefaut.__table__.create(conn)
        conn.execute(text(
            "INSERT INTO planning_matiere_salle_defaut (id, planning_id, matiere, jury, salle_id, "
            "salle_preparation_id, surveillant_id, surveillant2_id) SELECT id, planning_id, matiere, "
            "COALESCE(jury, 1), salle_id, salle_preparation_id, surveillant_id, surveillant2_id "
            "FROM _ancien_salle_defaut"
        ))
        conn.execute(text("DROP TABLE _ancien_salle_defaut"))


def _bootstrap_admin():
    """
    Garantit qu'un compte super-admin existe, via ADMIN_USERNAME / ADMIN_PASSWORD.
    Ne fait rien si un super-admin actif existe déjà (les variables ne servent qu'à l'amorçage).
    """
    from app.core.auth import hash_password

    with SessionLocal() as db:
        if db.query(Admin).filter_by(role="super_admin", actif=True).first():
            return
        username = os.getenv("ADMIN_USERNAME")
        password = os.getenv("ADMIN_PASSWORD")
        if not username or not password:
            return
        username = username.strip()
        existing = db.query(Admin).filter_by(username=username).first()
        if existing:
            existing.role = "super_admin"
            existing.actif = True
            print(f"[startup] Compte admin promu super-admin : {username}", flush=True)
        else:
            db.add(Admin(username=username, password_hash=hash_password(password), role="super_admin"))
            print(f"[startup] Compte admin initial créé (super-admin) : {username}", flush=True)
        db.commit()
        print(f"[startup] Compte admin initial créé : {username}", flush=True)


def _nettoyer_inscriptions_orphelines():
    """Annule les inscriptions restées ACTIVE sans aucune épreuve (journées supprimées)."""
    from app.services.inscriptions import annuler_inscriptions_orphelines
    db = SessionLocal()
    try:
        n = annuler_inscriptions_orphelines(db)
        db.commit()
        if n:
            print(f"[startup] {n} inscription(s) sans épreuve annulée(s)", flush=True)
    finally:
        db.close()


def _reprise_historique_planches():
    """
    Une seule fois (journal vide) : inscrit au journal les planches déjà assignées avant sa
    mise en place, pour que l'historique parte bien du début.
    """
    from app.models.epreuve import Epreuve
    from app.models.planche import Planche
    from app.models.planche_historique import PlancheHistorique
    from app.services.planche_historique import journaliser_planche
    db = SessionLocal()
    try:
        if db.query(PlancheHistorique.id).first() is not None:
            return
        eps = db.query(Epreuve).filter(Epreuve.planche_id.isnot(None)).all()
        for ep in eps:
            journaliser_planche(db, "REPRISE", ep, db.get(Planche, ep.planche_id))
        db.commit()
        if eps:
            print(f"[startup] Historique des planches : {len(eps)} assignation(s) existante(s) reprise(s)", flush=True)
    finally:
        db.close()


def _init_messages_types():
    """Crée les Messages-types manquants dès le démarrage : sans cela, un modèle ajouté
    dans le code (ex. PLACE_LIBEREE) n'existait en base qu'après l'ouverture de
    Paramétrages > Messages-type, et l'email correspondant échouait jusque-là."""
    from app.api.parametrages import init_message_types
    db = SessionLocal()
    try:
        init_message_types(db)
    finally:
        db.close()


def _rattraper_liens_planning():
    """Lien examinateur/surveillant ↔ planning des affectations faites avant l'écouteur
    (services/liens_planning) : sans lui, ils restaient « Non associé »."""
    from app.services.liens_planning import SQL_RATTRAPAGE
    with engine.connect() as conn:
        total = 0
        for sql in SQL_RATTRAPAGE:
            total += conn.execute(text(sql)).rowcount or 0
        conn.commit()
    if total:
        print(f"[startup] {total} lien(s) intervenant ↔ planning ajouté(s) d'après les affectations", flush=True)


def _rattacher_planches_planning():
    """Planches importées avant le rattachement à un planning : on les rattache au planning
    des épreuves où elles sont assignées (s'il est unique), ou au seul planning existant."""
    from app.services.planches_planning import SQL_RATTACHEMENT
    with engine.connect() as conn:
        total = 0
        for sql in SQL_RATTACHEMENT:
            total += conn.execute(text(sql)).rowcount or 0
        conn.commit()
    if total:
        print(f"[startup] {total} planche(s) rattachée(s) à un planning", flush=True)


def _init_db():
    try:
        Base.metadata.create_all(bind=engine)
        _run_migrations()
        _rattraper_liens_planning()
        _rattacher_planches_planning()
        _bootstrap_admin()
        _init_messages_types()
        _nettoyer_inscriptions_orphelines()
        _reprise_historique_planches()
        print("[startup] DB init OK", flush=True)
    except Exception as e:
        print(f"[startup] DB init error: {e}", flush=True)


