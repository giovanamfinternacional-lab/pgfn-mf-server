# Webform M&F-PROSPEÇÃO — servidor de produção

Cria empresas no Bitrix24 (funil M&F-PROSPEÇÃO) através do formulário público
nativo do Bitrix, usando um navegador real (Playwright headless) para
preencher e clicar em "Enviar" — porque a REST API desta conta Bitrix está
bloqueada para escrita, e o POST HTTP puro contra o endpoint do formulário
não funciona (ver `claude/webform-crm-prospeccao-estrutura-post-30-11-2026.md`
no projeto "BITRIX AUTOMAÇÃO").

Confirmado em testes: o Bitrix24 **não** bloqueia IP de datacenter (diferente
da PGFN), então este servidor roda 100% na nuvem, sem depender do PC da
Giovana nem de Tailscale.

## Endpoints

- `GET /health` — verifica se o servidor está no ar.
- `POST /criar-empresa` — cria uma empresa (+ contato) via webform. Ver o
  corpo esperado no topo de `server.js`. Campos obrigatórios: `contatoNome`,
  `contatoSobrenome`, `nomeEmpresa`.

## Autenticação

Se a variável de ambiente `WEBFORM_API_KEY` estiver definida, toda chamada a
`/criar-empresa` precisa do header `x-api-key: <chave>` (ou `?key=<chave>`
na URL). Sem essa variável, o endpoint fica aberto — **defina a chave antes
de colocar a URL em produção**, já que o endpoint cria registros reais no CRM.

## Deploy

Hospedado no Render.com. Ver `render.yaml`. Dependências: `express` +
`playwright` (Chromium headless, instalado via `postinstall`). O serviço
precisa de `PLAYWRIGHT_BROWSERS_PATH=0` tanto no Build Command quanto como
variável de ambiente persistente (lição aprendida no teste descartável de
30/11/2026 — sem isso, o binário do Chromium não é encontrado em runtime).

## Campo "Responsável"

O formulário já está configurado (Características do Formulário →
Configurações → Responsável = "GIOVANA - M&F INTERNACIONAL"), então toda
empresa criada por este servidor já sai com `ASSIGNED_BY_ID` correto — não
precisa de nenhum ajuste no payload.

## Limitações conhecidas (pendentes)

- Formato de telefone aceito pelo campo ainda não confirmado com certeza
  (máscara visual vs. formato limpo `+55...`).
- Este servidor cobre só o funil M&F-PROSPEÇÃO (`b24_form_id=35`). Os outros
  4 funis (REND360, SMALL, FINANCE, OURO/PARCEIROS) precisam de formulários
  próprios configurados da mesma forma (incluindo o campo Responsável), e de
  uma rota/parâmetro adicional aqui para escolher qual formulário preencher.
