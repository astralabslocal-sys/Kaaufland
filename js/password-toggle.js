// Blendet den Inhalt eines Passwortfelds ein/aus (Auge-Icon). Funktioniert fuer
// beliebig viele ".password-field"-Bloecke auf einer Seite (Login, Passwort
// aendern, ...) - jedes Feld braucht nur die Struktur:
//   <div class="password-field">
//     <input type="password" ...>
//     <button type="button" class="password-toggle" aria-label="..." aria-pressed="false">
//       <svg>...<g class="eye-open">...</g><path class="eye-closed" style="display:none">...</path></svg>
//     </button>
//   </div>
'use strict';

document.querySelectorAll('.password-toggle').forEach(function (toggle) {
  var field = toggle.closest('.password-field');
  var input = field && field.querySelector('input');
  if (!input) return;

  toggle.addEventListener('click', function () {
    var showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    toggle.setAttribute('aria-pressed', String(!showing));
    toggle.setAttribute('aria-label', showing ? 'Passwort anzeigen' : 'Passwort verbergen');
    var open = toggle.querySelector('.eye-open');
    var closed = toggle.querySelector('.eye-closed');
    if (open) open.style.display = showing ? '' : 'none';
    if (closed) closed.style.display = showing ? 'none' : '';
  });
});
