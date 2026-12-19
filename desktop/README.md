# Mascote — apps de desktop (Mac e Windows)

Aplicativo nativo feito com [Tauri 2](https://tauri.app): uma janela do sistema (WebKit no Mac, WebView2 no
Windows) que abre o servidor Mascote da empresa. Instaladores pequenos (~2–5 MB), sem Electron.

- **Primeiro uso:** a pessoa informa o endereço do Mascote da empresa (ex.: `https://mascote.suaempresa.com.br`).
  Fica salvo neste computador; para trocar: menu **Mascote → Trocar servidor…** (⌘⇧S / Ctrl+Shift+S).
- **Segurança:** só `https://` (http apenas para `localhost`); a janela só navega dentro do servidor
  configurado — outros links abrem no navegador; a página remota não tem acesso às funções nativas.

## Desenvolvimento
```bash
cd desktop && npm install
npx tauri dev          # abre o app (rode a web em http://localhost:3000 e informe esse endereço)
cargo test --manifest-path src-tauri/Cargo.toml
npx tauri build        # gera Mascote.app e .dmg (no Mac) ou .msi e .exe (no Windows)
npm run icons          # regenera os ícones a partir de app-icon.svg
```

## Instaladores
O workflow `.github/workflows/desktop.yml` gera os dois no GitHub Actions (Mac universal: Apple Silicon e
Intel; Windows: `.msi` e `.exe`). Rode-o manualmente em *Actions → Apps de desktop → Run workflow* e baixe em
*Artifacts*, ou publique uma tag `v0.1.0` para anexar os instaladores a uma release.

**Assinatura:** os instaladores ainda não são assinados. No Mac, abra pela primeira vez com clique direito →
*Abrir*; no Windows, o SmartScreen pede *Mais informações → Executar assim mesmo*. Para distribuir sem esses
avisos é preciso um certificado Apple Developer ID (com notarização) e um certificado de assinatura de código
para Windows.
