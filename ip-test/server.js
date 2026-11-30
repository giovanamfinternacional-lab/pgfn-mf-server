// Teste de IP de datacenter x Bitrix24 webform
// Objetivo: confirmar se o Bitrix24 bloqueia/rejeita submissões vindas de um IP
// de datacenter (como o PGFN faz), ou se funciona normalmente como num PC comum.
//
// Rotas:
//   GET  /            -> status simples ("ok"), útil para checar se o deploy subiu
//   GET  /myip        -> mostra o IP público de saída deste servidor (para conferência)
//   GET  /run-test    -> roda o teste real: abre o webform público, preenche os campos
//                        simples (deixa DATA e PORTE em branco de propósito) e clica
//                        em "Enviar" de verdade via Playwright.
//
// Este teste deliberadamente NÃO preenche "DATA ABERTURA" (#b24-form-field-5) nem
// "PORTE NA RECEITA" (#b24-form-field-6), que são dropdowns customizados complexos.
// Se o Bitrix rejeitar por "campo obrigatório faltando", isso já prova que a
// requisição passou pela camada anti-bot (ou seja, o IP de datacenter NÃO foi
// bloqueado) — só faltou dado. Se rejeitar com a mensagem genérica de erro que já
// vimos no teste de fetch puro ("Infelizmente, a mensagem não foi enviada..."),
// é sinal de bloqueio de IP/anti-bot mesmo com clique real de um browser.
//
// IMPORTANTE: este é um teste descartável. Depois de confirmar o resultado,
// o serviço no Render deve ser apagado, e qualquer registro de teste criado no
// Bitrix deve ser excluído.

const express = require('express');
const { chromium } = require('playwright');

const app = express();
const PORT = process.env.PORT || 10000;

const PUBLIC_FORM_URL = 'https://b24-0cnln9.bitrix24.site/crm_form_ieyja/';

app.get('/', (req, res) => {
  res.send('ok - bitrix-ip-test server rodando');
});

app.get('/myip', async (req, res) => {
  try {
    const r = await fetch('https://api.ipify.org?format=json');
    const data = await r.json();
    res.json({ outbound_ip: data.ip });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

app.get('/run-test', async (req, res) => {
  const log = [];
  const push = (msg) => {
    console.log(msg);
    log.push(msg);
  };

  let browser;
  try {
    push('Lançando Chromium headless...');
    browser = await chromium.launch({
      headless: true,
      channel: 'chromium', // força o binário completo do Chromium, não o chromium_headless_shell
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const context = await browser.newContext({
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    });
    const page = await context.newPage();

    push(`Navegando para ${PUBLIC_FORM_URL} ...`);
    await page.goto(PUBLIC_FORM_URL, { waitUntil: 'networkidle', timeout: 60000 });
    push('Página carregada.');

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const testCompanyName = `TESTE RENDER DATACENTER ${stamp}`;

    // Marcas de teste bem identificáveis, para localizar e apagar depois.
    const fieldValues = {
      'b24-form-field-1': 'TesteDatacenter',       // Nome (contato)
      'b24-form-field-2': 'RenderIO',              // Sobrenome (contato)
      'b24-form-field-3': '+55-(47)-9999-0000-0',  // Telefone
      'b24-form-field-4': 'teste.datacenter.render@example.com', // E-mail
      // field-5 (DATA ABERTURA) -> deixado em branco de propósito
      // field-6 (PORTE NA RECEITA) -> deixado em branco de propósito
      'b24-form-field-7': testCompanyName,         // Nome da Empresa
      'b24-form-field-8': '00000000000191',        // CNPJ (fake, formato válido de 14 dígitos)
      'b24-form-field-9': 'Rua Teste Render',       // Endereço
      'b24-form-field-10': '123',                   // Número
      'b24-form-field-11': 'Blumenau',               // Cidade
      'b24-form-field-12': 'SC',                     // Estado
      'b24-form-field-13': '89000-000',              // CEP
      'b24-form-field-14': '1000',                   // Capital Social
    };

    for (const [id, value] of Object.entries(fieldValues)) {
      try {
        const locator = page.locator(`#${id}`);
        await locator.click({ timeout: 5000 });
        await locator.fill(value, { timeout: 5000 });
        push(`Preenchido #${id} = "${value}"`);
      } catch (e) {
        push(`AVISO: falha ao preencher #${id}: ${e.message}`);
      }
    }

    // Clica especificamente no botão "Enviar" (não "Reenviar")
    push('Procurando botão "Enviar"...');
    const submitBtn = page.locator('button.b24-form-btn[type="submit"]', { hasText: 'Enviar' }).first();
    const btnCount = await submitBtn.count();

    if (btnCount === 0) {
      push('ERRO: botão "Enviar" não encontrado.');
      await browser.close();
      return res.status(500).json({ success: false, testCompanyName, log });
    }

    push('Clicando em "Enviar" e aguardando resposta da submissão...');

    const [response] = await Promise.all([
      page.waitForResponse((resp) => resp.url().includes('crm.site.form.fill'), { timeout: 20000 }).catch((e) => {
        push(`Timeout/erro aguardando resposta de rede: ${e.message}`);
        return null;
      }),
      submitBtn.click({ timeout: 5000 }),
    ]);

    if (!response) {
      // Deu tempo de espera sem resposta de rede capturada; tira um print do estado da página para diagnóstico
      push('Nenhuma resposta de rede capturada para crm.site.form.fill.');
      const bodyText = await page.locator('body').innerText().catch(() => '(falha ao ler texto da página)');
      push(`Texto visível da página após o clique: ${bodyText.slice(0, 500)}`);
      await browser.close();
      return res.json({ success: false, testCompanyName, log });
    }

    const status = response.status();
    const body = await response.text();
    push(`Resposta recebida. HTTP status: ${status}`);
    push(`Corpo da resposta: ${body}`);

    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      parsed = null;
    }

    const success = !!(parsed && parsed.result && parsed.result.resultId);
    push(success ? `✅ SUCESSO - resultId: ${parsed.result.resultId}` : '❌ FALHA - sem resultId na resposta (pode ser campo obrigatório faltando OU bloqueio de IP)');

    await browser.close();
    return res.json({
      success,
      testCompanyName,
      httpStatus: status,
      responseBody: parsed || body,
      log,
    });
  } catch (err) {
    push(`ERRO GERAL: ${err.message}`);
    if (browser) await browser.close().catch(() => {});
    return res.status(500).json({ success: false, error: err.message, log });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor de teste rodando na porta ${PORT}`);
});
