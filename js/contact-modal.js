// Öffnet/schließt das Kontaktformular ("E-Mail schreiben").
// Jeder Link/Button mit der Klasse "open-contact" öffnet es - aktuell der
// Button oben im Kopfbereich und der große Button im Kontakt-Abschnitt unten.
// Ohne JavaScript bleiben das normale mailto:-Links (Fallback).
'use strict';

(function () {
  var backdrop = document.getElementById('contactBackdrop');
  var modal = document.getElementById('contactModal');
  if (!backdrop || !modal) return;

  var formView = document.getElementById('contactFormView');
  var thanksView = document.getElementById('contactThanksView');
  var lastTrigger = null;

  function open(trigger) {
    lastTrigger = trigger || null;
    backdrop.classList.add('open');
    modal.classList.add('open');
    document.body.classList.add('modal-open');
    // Fokus ins Fenster (erstes leeres Feld), damit man direkt tippen kann.
    var first = modal.querySelector('#contactFormView:not([hidden]) input:not(.hp-field):not([type=checkbox]):not([type=radio]):not([type=file]), #contactThanksView:not([hidden]) button');
    if (first) setTimeout(function () { first.focus(); }, 50);
  }
  function close() {
    backdrop.classList.remove('open');
    modal.classList.remove('open');
    document.body.classList.remove('modal-open');
    if (lastTrigger) lastTrigger.focus();
  }

  document.addEventListener('click', function (e) {
    var trigger = e.target.closest('.open-contact');
    if (trigger) {
      e.preventDefault();
      if (formView) formView.hidden = false;
      if (thanksView) thanksView.hidden = true;
      open(trigger);
    }
  });

  document.getElementById('contactClose').addEventListener('click', close);
  var thanksCloseBtn = document.getElementById('contactThanksClose');
  if (thanksCloseBtn) thanksCloseBtn.addEventListener('click', close);
  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && modal.classList.contains('open')) close();
  });

  var form = modal.querySelector('form.contact-form');

  // "?"-Knopf neben einer Frage: Hinweistext auf-/zuklappen.
  modal.querySelectorAll('.q-hint-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var box = document.getElementById(btn.getAttribute('aria-controls'));
      var show = box.hidden;
      box.hidden = !show;
      btn.setAttribute('aria-expanded', show ? 'true' : 'false');
    });
  });

  // Fragen, die nur bei einer bestimmten Antwort gelten (Frage 5 nur, wenn
  // bei Frage 4 "Nein" gewählt wurde). Dann sind sie auch Pflicht.
  function updateConditional() {
    if (!form) return;
    form.querySelectorAll('[data-show-if]').forEach(function (block) {
      var parts = block.getAttribute('data-show-if').split('=');
      var checked = form.querySelector('input[name="' + parts[0] + '"]:checked');
      var show = !!checked && checked.value === parts[1];
      block.hidden = !show;
      block.querySelectorAll('input').forEach(function (inp) {
        inp.required = show;
        if (!show && inp.type === 'radio') inp.checked = false;
      });
    });
  }
  if (form) {
    form.addEventListener('change', updateConditional);
    updateConditional();
  }

  // Fotos: Anzahl begrenzen, Auswahl anzeigen und große Handyfotos vor dem
  // Hochladen verkleinern (spart Datenvolumen, passt sicher in die E-Mail).
  var fileInput = form && form.querySelector('input[type=file]');
  var fileList = form && form.querySelector('.q-files');
  var MAX_SIDE = 2000;
  var SHRINK_ABOVE = 1.5 * 1024 * 1024;

  function shrink(file) {
    return new Promise(function (resolve) {
      if (file.size <= SHRINK_ABOVE || !/^image\/(jpeg|png|webp)$/.test(file.type) || !window.createImageBitmap) {
        return resolve(file);
      }
      createImageBitmap(file).then(function (bmp) {
        var scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(bmp.width * scale);
        canvas.height = Math.round(bmp.height * scale);
        canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(function (blob) {
          if (!blob || blob.size >= file.size) return resolve(file);
          resolve(new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.85);
      }).catch(function () { resolve(file); });
    });
  }

  if (fileInput && window.DataTransfer) {
    fileInput.addEventListener('change', function () {
      var max = Number(fileInput.getAttribute('data-max-files')) || 3;
      var files = Array.prototype.slice.call(fileInput.files, 0, max);
      var tooMany = fileInput.files.length > max;
      Promise.all(files.map(shrink)).then(function (small) {
        var dt = new DataTransfer();
        small.forEach(function (f) { dt.items.add(f); });
        fileInput.files = dt.files;
        fileList.innerHTML = '';
        small.forEach(function (f) {
          var li = document.createElement('li');
          li.textContent = f.name + ' (' + (f.size / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB)';
          fileList.appendChild(li);
        });
        if (tooMany) {
          var note = document.createElement('li');
          note.className = 'q-files-warn';
          note.textContent = 'Es werden nur die ersten ' + max + ' Fotos übernommen.';
          fileList.appendChild(note);
        }
      });
    });
  }

  // Nach dem Absenden: ?kontakt=danke -> Danke-Ansicht; bei Fehlern rendert
  // der Server die Seite mit Fehlermeldungen und ausgefüllten Feldern neu.
  var status = document.body.dataset.contactStatus;
  if (status === 'danke') {
    if (formView) formView.hidden = true;
    if (thanksView) thanksView.hidden = false;
    open();
  } else if (status === 'fehler') {
    open();
  }
})();
