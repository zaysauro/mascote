const { invoke } = window.__TAURI__.core;
const form = document.getElementById("f");
const input = document.getElementById("url");
const err = document.getElementById("err");
const go = document.getElementById("go");

function showError(msg) { err.textContent = msg; err.hidden = !msg; }

async function connect(url) {
  go.disabled = true; showError("");
  try {
    await invoke("set_server", { url });   // validates, saves and opens the server
  } catch (e) {
    showError(String(e)); go.disabled = false;
  }
}

form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  let url = input.value.trim();
  if (url && !/^[a-z]+:\/\//i.test(url)) url = "https://" + url;
  if (!url) { showError("Informe o endereço."); return; }
  connect(url);
});

(async () => {
  const changing = new URLSearchParams(location.search).has("trocar");
  const saved = await invoke("get_server");
  if (saved) input.value = saved;
  if (saved && !changing) connect(saved); else input.focus();
})();
