// Servidor de produção — cria registros no Bitrix24 via webform público,
// contornando o bloqueio da REST API para escrita.
//
// Por que existe: a REST API do Bitrix24 desta conta está bloqueada para
// ESCRITA (crm.company.add, crm.deal.add, etc. falham). O webform público
// nativo (crm.site.form.fill) continua funcionando, mas só aceita submissões
// que pareçam vir de um clique real de usuário na página renderizada — POST
// HTTP puro (fetch/XHR) foi testado exaustivamente e falha sempre. Por isso
// este servidor usa Playwright (navegador real, headless) para abrir o
// formulário, preencher os campos e clicar em "Enviar", de verdade.
//
// Confirmado em 30/11/2026: o Bitrix24 NÃO bloqueia IP de datacenter (ao
// contrário da PGFN) — esta automação pode rodar inteiramente na nuvem.
//
// Ver documentação completa do projeto:
//  - claude/webform-crm-prospeccao-estrutura-post-30-11-2026.md (mapeamento de campos)
//  - claude/correcao-responsavel-webform-30-11-2026.md (fix do campo Responsável)

const express = require('express');
const { chromium } = require('playwright');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 10000;
const API_KEY = process.env.WEBFORM_API_KEY || null;

const PUBLIC_FORM_URL = 'https://b24-0cnln9.bitrix24.site/crm_form_ieyja/';

// Enum do campo PORTE NA RECEITA (combobox customizado, não <select> nativo).
// Chaves aceitas no corpo da requisição: "ME", "EPP", "DEMAIS" (case-insensitive).
const PORTE_LABELS = {
  ME: 'ME',
  EPP: 'EPP',
  DEMAIS: 'Demais',
};

function checkApiKey(req, res, next) {
  if (!API_KEY) return next(); // sem chave configurada = sem checagem (defina WEBFORM_API_KEY em produção)
  const sent = req.header('x-api-key') || req.query.key;
  if (sent !== API_KEY) {
    return res.status(401).json({ success: false, error: 'API key inválida ou ausente' });
  }
  next();
}

app.get('/', (req, res) => {
  res.send('ok - webform-mf-prospeccao server rodando');
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

/**
 * POST /criar-empresa
 *
 * Corpo esperado (todos os campos de texto são opcionais exceto onde indicado;
 * omitir um campo = deixar em branco no formulário):
 * {
 *   "contatoNome": "Fulano",            // Nome (contato) - obrigatório
 *   "contatoSobrenome": "Silva",        // Sobrenome (contato) - obrigatório
 *   "telefone": "+5511999999999",
 *   "email": "contato@empresa.com",
 *   "dataAbertura": "15/03/2010",       // formato dd/mm/aaaa
 *   "porte": "ME",                       // "ME" | "EPP" | "DEMAIS"
 *   "nomeEmpresa": "EMPRESA LTDA",       // Nome da Empresa - obrigatório
 *   "cnpj": "12345678000199",
 *   "endereco": "Rua Exemplo",
 *   "numero": "123",
 *   "cidade": "Blumenau",
 *   "estado": "SC",
 *   "cep": "89000-000",
 *   "capitalSocial": "2500000"           // número, sem formatação
 * }
 */
app.post('/criar-empresa', checkApiKey, async (req, res) => {
  const log = [];
  const push = (msg) => {
    console.log(msg);
    log.push(msg);
  };

  const data = req.body || {};

  if (!data.nomeEmpresa) {
    return res.status(400).json({ success: false, error: 'Campo "nomeEmpresa" é obrigatório', log });
  }

  let browser;
  try {
    push('Lançando Chromium headless...');
    browser = await chromium.launch({
      headless: true,
      channel: 'chromium',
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

    // BUG CRÍTICO descoberto em 30/11/2026: o campo TELEFONE (#b24-form-field-3)
    // às vezes já vem com o valor "+55" sozinho (telefone incompleto, só o
    // código do país) mesmo sem preenchermos nada — provável autofill do
    // Chromium/locale pt-BR. Um telefone "+55" sozinho faz a validação
    // client-side do Bitrix REJEITAR a submissão SILENCIOSAMENTE: o clique em
    // "Enviar" não dispara nenhum erro visível nem requisição de rede, o form
    // só volta ao topo com o campo telefone focado. Testado manualmente: com
    // o campo telefone 100% vazio, a submissão funciona perfeitamente; com
    // "+55" sozinho, ela falha sempre. Por isso, limpamos este campo
    // explicitamente logo após carregar a página, ANTES de qualquer outro
    // preenchimento, independente do que o autofill tenha colocado nele.
    try {
      await page.evaluate(() => {
        const tel = document.getElementById('b24-form-field-3');
        if (tel) {
          const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          nativeSetter.call(tel, '');
          tel.dispatchEvent(new Event('input', { bubbles: true }));
          tel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      push('Campo TELEFONE limpo preventivamente (evita autofill "+55" incompleto que bloqueia a submissão).');
    } catch (e) {
      push(`AVISO: falha ao limpar campo TELEFONE preventivamente: ${e.message.split('\n')[0]}`);
    }

    // Campo DATA ABERTURA (#b24-form-field-5) é um <input readonly> controlado
    // por um widget de date-picker/calendário. .click() abre o calendário, mas
    // .fill() nunca funciona em campo readonly (Playwright recusa e estoura
    // timeout). Confirmado via inspeção do DOM em 30/11/2026: setar o .value
    // via setter nativo + disparar eventos input/change funciona perfeitamente
    // e nem chega a abrir o calendário — evitando também o problema do overlay
    // bloqueando cliques em campos seguintes.
    if (data.dataAbertura) {
      try {
        await page.evaluate((value) => {
          const field = document.getElementById('b24-form-field-5');
          const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          nativeSetter.call(field, value);
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        }, data.dataAbertura);
        push(`Preenchido #b24-form-field-5 (DATA ABERTURA, via JS) = "${data.dataAbertura}"`);
      } catch (e) {
        push(`AVISO: falha ao preencher DATA ABERTURA via JS: ${e.message.split('\n')[0]}`);
      }
    }

    // Campos de texto simples (id -> valor), na ordem do formulário.
    const textFields = {
      'b24-form-field-1': data.contatoNome || '',
      'b24-form-field-2': data.contatoSobrenome || '',
      'b24-form-field-3': data.telefone || '',
      'b24-form-field-4': data.email || '',
      'b24-form-field-7': data.nomeEmpresa || '',
      'b24-form-field-8': data.cnpj || '',
      'b24-form-field-9': data.endereco || '',
      'b24-form-field-10': data.numero || '',
      'b24-form-field-11': data.cidade || '',
      'b24-form-field-12': data.estado || '',
      'b24-form-field-13': data.cep || '',
      'b24-form-field-14': data.capitalSocial != null ? String(data.capitalSocial) : '',
    };

    for (const [id, value] of Object.entries(textFields)) {
      if (!value) continue; // deixa em branco se não enviado
      try {
        const locator = page.locator(`#${id}`);
        try {
          await locator.click({ timeout: 5000 });
        } catch (clickErr) {
          // Provável overlay (ex.: date-picker de um campo anterior) ainda cobrindo a
          // tela. Tenta fechar com Escape e clicar de novo antes de desistir.
          push(`Clique em #${id} falhou na 1ª tentativa (${clickErr.message.split('\n')[0]}), tentando fechar possível overlay e repetir...`);
          await page.keyboard.press('Escape').catch(() => {});
          await page.waitForTimeout(300);
          await locator.click({ timeout: 5000 });
        }
        await locator.fill(value, { timeout: 5000 });
        push(`Preenchido #${id} = "${value}"`);
      } catch (e) {
        push(`AVISO: falha ao preencher #${id}: ${e.message.split('\n')[0]}`);
      }
    }

    // Campo PORTE NA RECEITA — combobox customizado (não aceita .fill()).
    // Precisa: clicar para abrir o dropdown, depois clicar na opção pelo texto.
    if (data.porte) {
      const key = String(data.porte).toUpperCase();
      const label = PORTE_LABELS[key];
      if (!label) {
        push(`AVISO: valor de "porte" não reconhecido ("${data.porte}"), esperado ME/EPP/DEMAIS — campo deixado em branco.`);
      } else {
        try {
          const combo = page.getByRole('combobox', { name: /PORTE NA RECEITA/i });
          await combo.click({ timeout: 5000 });
          await page.getByText(label, { exact: true }).first().click({ timeout: 5000 });
          push(`Selecionado PORTE NA RECEITA = "${label}"`);
        } catch (e) {
          push(`AVISO: falha ao selecionar PORTE NA RECEITA: ${e.message}`);
        }
      }
    }

    push('Procurando botão "Enviar"...');
    const submitBtn = page.locator('button.b24-form-btn[type="submit"]', { hasText: 'Enviar' }).first();
    const btnCount = await submitBtn.count();

    if (btnCount === 0) {
      push('ERRO: botão "Enviar" não encontrado.');
      await browser.close();
      return res.status(500).json({ success: false, nomeEmpresa: data.nomeEmpresa, log });
    }

    // Pequena pausa antes de enviar: em testes seguidos observou-se que clicar
    // em "Enviar" imediatamente após selecionar o combobox PORTE NA RECEITA
    // (sem dar tempo do estado interno do form se estabilizar) faz a submissão
    // falhar silenciosamente — o form reseta sem erro visível e sem disparar a
    // chamada de rede crm.site.form.fill.
    await page.waitForTimeout(800);

    push('Clicando em "Enviar" e aguardando resposta da submissão...');

    const [response] = await Promise.all([
      page.waitForResponse((resp) => resp.url().includes('crm.site.form.fill'), { timeout: 30000 }).catch((e) => {
        push(`Timeout/erro aguardando resposta de rede: ${e.message}`);
        return null;
      }),
      submitBtn.click({ timeout: 5000 }),
    ]);

    // Se não capturamos a resposta de rede na primeira tentativa, tenta
    // clicar em "Enviar" novamente — pode ser que o clique não tenha
    // registrado (overlay, estado do form) e o form ainda esteja preenchido
    // e pronto para envio.
    let finalResponse = response;
    if (!finalResponse) {
      push('Tentando novamente: clicando em "Enviar" uma segunda vez...');
      try {
        const stillThere = await submitBtn.count();
        if (stillThere > 0) {
          const [retryResponse] = await Promise.all([
            page.waitForResponse((resp) => resp.url().includes('crm.site.form.fill'), { timeout: 20000 }).catch((e) => {
              push(`Timeout/erro na 2ª tentativa: ${e.message}`);
              return null;
            }),
            submitBtn.click({ timeout: 5000 }),
          ]);
          finalResponse = retryResponse;
        } else {
          push('Botão "Enviar" não está mais presente (form pode ter resetado).');
        }
      } catch (e) {
        push(`AVISO: falha na 2ª tentativa de clicar em Enviar: ${e.message.split('\n')[0]}`);
      }
    }
    if (!finalResponse) {
      push('Nenhuma resposta de rede capturada para crm.site.form.fill.');
      const bodyText = await page.locator('body').innerText().catch(() => '(falha ao ler texto da página)');
      push(`Texto visível da página após o clique: ${bodyText.slice(0, 500)}`);
      await browser.close();
      return res.json({ success: false, nomeEmpresa: data.nomeEmpresa, log });
    }

    const status = finalResponse.status();
    const body = await finalResponse.text();
    push(`Resposta recebida. HTTP status: ${status}`);
    push(`Corpo da resposta: ${body}`);

    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      parsed = null;
    }

    const success = !!(parsed && parsed.result && parsed.result.resultId);
    push(success
      ? `✅ SUCESSO - resultId: ${parsed.result.resultId}`
      : '❌ FALHA - sem resultId na resposta (verificar campo obrigatório faltando ou outro erro)');

    await browser.close();
    return res.json({
      success,
      nomeEmpresa: data.nomeEmpresa,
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
  console.log(`Servidor webform-mf-prospeccao rodando na porta ${PORT}`);
  console.log(API_KEY ? 'Autenticação por API key: ATIVA' : 'Autenticação por API key: DESATIVADA (defina WEBFORM_API_KEY)');
});
