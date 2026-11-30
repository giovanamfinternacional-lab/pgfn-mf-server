# Teste descartável: IP de datacenter x Bitrix24 webform

Este diretório contém um servidor **temporário e descartável**, criado só para
responder uma pergunta: o Bitrix24 bloqueia/rejeita submissões vindas de um IP
de datacenter (como o PGFN faz), ou aceita normalmente?

**Depois de obter a resposta, apague o serviço no Render e, se preferir, esta
pasta do repositório.** Não faz parte do servidor PGFN de produção.

## Como rodar no Render

1. No painel do Render, crie um novo **Web Service**.
2. Conecte este repositório (`pgfn-mf-server`).
3. Em **Root Directory**, coloque: `ip-test`
4. Build Command: `npm install && npx playwright install --with-deps chromium`
5. Start Command: `node server.js`
6. Plano: Free está OK para este teste.
7. Deploy.

## Como usar

Depois do deploy, acesse (substituindo pela URL real do seu serviço):

- `https://SEU-SERVICO.onrender.com/` → deve responder "ok" (confirma que subiu)
- `https://SEU-SERVICO.onrender.com/myip` → mostra o IP público de saída do servidor
- `https://SEU-SERVICO.onrender.com/run-test` → roda o teste real contra o
  formulário do Bitrix24 (demora alguns segundos, pois abre um navegador
  headless de verdade)

## Interpretando o resultado de `/run-test`

- `"success": true` → a submissão foi aceita pelo Bitrix24 (não houve bloqueio
  de IP). Um registro de teste ("TESTE RENDER DATACENTER ...") foi criado no
  CRM e deve ser apagado depois.
- `"success": false` com a mensagem genérica *"Infelizmente, a mensagem não
  foi enviada, tente novamente mais tarde."* → forte indício de bloqueio
  anti-bot/IP de datacenter, mesmo com um navegador real (Playwright) fazendo
  a submissão.
- `"success": false` por outro motivo (ex: campo obrigatório faltando, já que
  os campos DATA e PORTE foram deixados em branco de propósito) → **isso
  também é uma resposta útil**: significa que a requisição passou pela camada
  anti-bot e chegou a ser processada, só faltou dado. Ou seja, o IP não foi o
  problema.

Leia o campo `"log"` da resposta para ver o passo a passo do que o script fez.
