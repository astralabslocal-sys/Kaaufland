// Zentrale Rechte-Logik. Alle Berechtigungs-Entscheidungen laufen über diese
// Funktionen, sowohl für das, was im Admin-Bereich angezeigt wird, als auch
// für die serverseitige Prüfung in den Routen (die Anzeige allein reicht nie).
'use strict';

const STAFF_ROLES = ['teamler', 'supporter', 'admin', 'owner'];

function isStaff(role) {
  return STAFF_ROLES.includes(role);
}

// Texte der Seite bearbeiten: nur Owner + Admin.
function canEditContent(role) {
  return role === 'owner' || role === 'admin';
}

// Gästebuch-Nachrichten bearbeiten/löschen: jeder eingeloggte Mitarbeiter.
function canModerateMessages(role) {
  return isStaff(role);
}

// Neue Mitarbeiter anlegen ("einstellen"): Admin und Owner.
function canCreateUsers(role) {
  return role === 'admin' || role === 'owner';
}

// Mitarbeiter kündigen / befördern / degradieren: nur Owner.
function canManageUsers(role) {
  return role === 'owner';
}

// Passwort einer anderen Person zurücksetzen. Grundsätzlich Admin + Owner -
// aber niemand darf damit ein gleich- oder höherrangiges Konto übernehmen:
// Der Owner darf alle zurücksetzen, ein Admin nur Supporter und Teamler.
// (Sonst könnte ein Admin das Owner-Passwort zurücksetzen und sich, wenn kein
// Mailversand eingerichtet ist, das neue Passwort selbst anzeigen lassen.)
function canResetPasswordOf(actorRole, targetRole) {
  if (!canCreateUsers(actorRole)) return false;
  if (actorRole === 'owner') return true;
  return targetRole === 'supporter' || targetRole === 'teamler';
}

// Kontaktanfragen (aus dem "E-Mail schreiben"-Fenster) ansehen und als
// erledigt markieren: jeder eingeloggte Mitarbeiter (Notfälle sollen
// schnell bei irgendwem im Team ankommen).
function canViewContactRequests(role) {
  return isStaff(role);
}

// Kontaktanfragen endgültig löschen: Owner + Admin.
function canDeleteContactRequests(role) {
  return role === 'owner' || role === 'admin';
}

// Petitions-Unterschriften ansehen, exportieren und löschen (z.B. auf Wunsch
// einer unterschreibenden Person, DSGVO): Owner + Admin.
function canViewSignatures(role) {
  return role === 'owner' || role === 'admin';
}

module.exports = {
  STAFF_ROLES,
  isStaff,
  canEditContent,
  canModerateMessages,
  canCreateUsers,
  canManageUsers,
  canResetPasswordOf,
  canViewContactRequests,
  canDeleteContactRequests,
  canViewSignatures,
};
