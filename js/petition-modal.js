// Öffnet/schließt das Petitions-Fenster ("Ein Taubenhaus für Dinslaken").
// Jeder Button mit der Klasse "open-petition" öffnet es - der eigentliche
// HTML-Inhalt dieser Buttons kommt aus den von der Datenbank gelieferten
// Textblöcken (sec8_body/sec10_body), deshalb per Klasse statt fester ID.
'use strict';

(function () {
  var backdrop = document.getElementById('petitionBackdrop');
  var modal = document.getElementById('petitionModal');
  if (!backdrop || !modal) return;

  var formView = document.getElementById('petitionFormView');
  var thanksView = document.getElementById('petitionThanksView');

  function open() {
    backdrop.classList.add('open');
    modal.classList.add('open');
  }
  function close() {
    backdrop.classList.remove('open');
    modal.classList.remove('open');
  }
  function showThanks() {
    if (formView) formView.hidden = true;
    if (thanksView) thanksView.hidden = false;
  }

  // Buttons, die das Fenster öffnen sollen, leben in Textblöcken, die jederzeit
  // über den Admin-Bereich neu gespeichert werden können -> Klick-Handler per
  // Event-Delegation auf document, nicht auf die einzelnen Buttons selbst.
  document.addEventListener('click', function (e) {
    if (e.target.closest('.open-petition')) {
      e.preventDefault();
      open();
    }
  });

  var closeBtn = document.getElementById('petitionClose');
  if (closeBtn) closeBtn.addEventListener('click', close);
  var thanksCloseBtn = document.getElementById('petitionThanksClose');
  if (thanksCloseBtn) thanksCloseBtn.addEventListener('click', close);
  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
  });

  // Nach einem erfolgreichen/fehlgeschlagenen Absenden leitet der Server mit
  // ?petition=danke bzw. ?petition=fehler zurück -> Fenster passend öffnen.
  var status = document.body.dataset.petitionStatus;
  if (status === 'danke') {
    showThanks();
    open();
  } else if (status === 'fehler') {
    open();
  }
})();
