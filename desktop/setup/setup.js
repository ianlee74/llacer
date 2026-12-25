// The setup window's two steps: the folder, then the recovery passphrase.
const $ = (id) => document.getElementById(id);
let place;

function show(p) {
  place = p;
  $("folder").textContent = p.shown;
  $("folder").title = p.folder;
  $("found").hidden = !p.existing;
  $("next").textContent = p.existing ? "Open this vault" : "Continue";
}
function step(id) {
  for (const s of document.querySelectorAll("section")) s.hidden = s.id !== id;
  $(id).querySelector("h1").focus();
}
async function finish(button, error) {
  button.disabled = true;
  error.textContent = "";
  const r = await window.setup.finish();
  if (r.error) {
    error.textContent = r.error;
    button.disabled = false;
  }
}

$("choose").onclick = async () => show(await window.setup.choose());
$("next").onclick = async () => {
  if (place.existing) return finish($("next"), $("where-error")); // it has its own passphrase already
  $("phrase").textContent = await window.setup.phrase();
  step("secret");
};
$("back").onclick = () => step("where");
$("copy").onclick = async () => {
  await window.setup.copy();
  $("copied").textContent = "Copied. Paste it into your password manager.";
};
$("saved").onchange = () => { $("create").disabled = !$("saved").checked; };
$("create").onclick = () => finish($("create"), $("secret-error"));

window.setup.start().then(show);
