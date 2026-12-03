// If the page script never starts (a file failed to load on a weak
// connection), show the "load again" notice instead of waiting forever.
setTimeout(function () {
  if (window.tierlistStarted) return;
  var notice = document.getElementById('load-error');
  if (!notice) return;
  notice.hidden = false;
  var button = document.getElementById('reload');
  if (button) {
    button.addEventListener('click', function () {
      window.location.reload();
    });
  }
}, 10000);
