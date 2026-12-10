from app.models.planning import Planning
from app.models.demi_journee import DemiJournee
from app.models.candidat import Candidat
from app.models.examinateur import Examinateur  # avant Epreuve (FK dep)
from app.models.epreuve import Epreuve
from app.models.journee_type import JourneeType
from app.models.journee_type_bloc import JourneeTypeBloc
from app.models.inscription import Inscription, InscriptionEpreuve
from app.models.liste_attente import ListeAttente
from app.models.note import Note
from app.models.message_type import MessageType
from app.models.matiere import Matiere
from app.models.salle import Salle
from app.models.examinateur_indisponibilite import ExaminateurIndisponibilite
from app.models.examinateur_planning import ExaminateurPlanning
from app.models.surveillant import Surveillant
from app.models.surveillant_planning import SurveillantPlanning
from app.models.planche import Planche
from app.models.planche_historique import PlancheHistorique
from app.models.planning_salle_defaut import PlanningMatiereSalleDefaut
from app.models.etablissement import Etablissement
from app.models.admin import Admin
from app.models.audit_log import AuditLog
from app.models.notification_admin import NotificationAdmin
from app.models.conflit_signale import ConflitSignale
from app.models.incoherence_signalee import IncoherenceSignalee
from app.models.rappel_envoye import RappelEnvoye
from app.models.changement_a_notifier import ChangementANotifier

# Date de fin des mots de passe provisoires, posée automatiquement (24 h)
from app.core.mot_de_passe import installer_suivi_provisoire
installer_suivi_provisoire()

# Lien examinateur/surveillant ↔ planning posé dès qu'une épreuve leur est affectée
from app.services.liens_planning import installer_liens_planning
installer_liens_planning()

# Salle ou horaire d'un créneau attribué modifié : file des emails au candidat et à l'examinateur
from app.services.changements import installer_suivi_changements
installer_suivi_changements()

__all__ = [
    "Planning",
    "DemiJournee",
    "Candidat",
    "Examinateur",
    "Epreuve",
    "JourneeType",
    "JourneeTypeBloc",
    "Inscription",
    "InscriptionEpreuve",
    "ListeAttente",
    "Note",
    "MessageType",
    "Matiere",
    "Salle",
    "ExaminateurIndisponibilite",
    "ExaminateurPlanning",
    "Surveillant",
    "SurveillantPlanning",
    "Planche",
    "PlancheHistorique",
    "PlanningMatiereSalleDefaut",
    "Etablissement",
    "Admin",
    "AuditLog",
]
