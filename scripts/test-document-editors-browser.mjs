/**
 * A ticket's offer and deviz editors: the same floating window, with the buttons in the same places.
 * Real editors and styles over a page that keeps changing, as the ticket page does; the external
 * services are simulated. Usage: node scripts/test-document-editors-browser.mjs [part of a name]
 */
import { build } from 'esbuild'
import { chromium, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import loadConfig from 'tailwindcss/loadConfig.js'

const root = process.cwd()
const SHOTS = path.join(root, 'test-results/document-editors')
const DESKTOP = { width: 1728, height: 950 }
const LAPTOP = { width: 1280, height: 720 }
const PHONE = { width: 360, height: 740 }

const mocks = {
  '@/lib/firebase/config': `export const db = null; export const auth = { currentUser: null }; export const storage = null;`,
  '@/lib/firebase/firestore': `
    const wait = () => new Promise(resolve => setTimeout(resolve, window.fixture.delay));
    // The database gives back the keys of a map in no fixed order: here, another one for every map.
    let turns = 0;
    const turned = value => {
      if (Array.isArray(value)) return value.map(turned);
      if (!value || typeof value !== 'object') return value;
      const keys = Object.keys(value), first = ++turns % (keys.length || 1);
      return Object.fromEntries([...keys.slice(first), ...keys.slice(0, first)].map(key => [key, turned(value[key])]));
    };
    const read = async kind => {
      const found = turned(window.fixture[kind]);
      await wait();
      if (window.fixture.offline) throw new Error('offline');
      window.fixture.reads.push(kind);
      return found;
    };
    export const getLucrareById = () => read('work');
    export const getClientById = () => read('client');
    export const updateLucrare = async (id, data) => {
      await wait(); // reads the ticket first, as the real one
      await wait();
      window.fixture.writes.push(data);
      for (const [key, value] of Object.entries(data))
        window.fixture.work[key] = value?.__append ? [...(window.fixture.work[key] || []), ...value.__append] : value;
    };
    export const addUserLogEntry = async () => {};
  `,
  '@/lib/installations/management-client': `export const workArrayUnion = (...values) => ({ __append: values });`,
  '@/contexts/AuthContext': `const userData = { uid: 'test', displayName: 'Dispecer Test' }; export const useAuth = () => ({ userData: { ...userData, role: window.fixture.role } });`,
  '@/hooks/use-toast': `
    import { toast as show, useToast } from ${JSON.stringify(path.join(root, 'hooks/use-toast.ts'))};
    export { useToast };
    export const toast = value => { window.fixture.toasts.push(value.title); return show(value); };
  `,
  '@/hooks/use-settings': `
    import { useSyncExternalStore } from 'react';
    const watch = notify => { addEventListener('settings', notify); return () => removeEventListener('settings', notify); };
    const terms = [{ id: '1', name: '100% avans' }, { id: '2', name: '50% avans, 50% la finalizare' }];
    export const useTargetList = id => ({ items: id.includes('payment') ? terms : [] });
    export const useTargetValue = id => ({ value: useSyncExternalStore(watch, () => window.fixture.settings[id]) });
  `,
  '@/lib/settings/offer-vat': `export const DEFAULT_OFFER_VAT_PERCENT = 21; export const getDefaultOfferVatPercent = async () => 21;`,
  '@/lib/utils/offer-pdf': `
    export { devizPdfFileName, offerPdfFileName } from ${JSON.stringify(path.join(root, 'lib/utils/offer-pdf.ts'))};
    export const generateOfferPdf = async input => {
      window.fixture.pdfs.push(structuredClone(input));
      await new Promise(resolve => setTimeout(resolve, window.fixture.delay));
      return new Blob(['pdf'], { type: 'application/pdf' });
    };
    export const generateDevizPdf = generateOfferPdf;
  `,
}

const entry = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { OfferEditorDialog } from './app/dashboard/lucrari/[id]/offer-editor-dialog';
  import { DevizEditorDialog } from './app/dashboard/lucrari/[id]/deviz-editor-dialog';
  import { useTicketTexts } from './app/dashboard/lucrari/[id]/use-ticket-texts';
  import { Toaster } from './components/ui/toaster';
  const row = (id, name, quantity, price) => ({ id, name, um: 'buc', quantity, price, total: quantity * price });
  const older = [row('a', 'Deplasare', 1, 356)];
  const latest = [row('a', 'Deplasare', 1, 356), row('b', 'Manopera', 4, 240), row('c', 'Cabluri', 2, 482)];
  const conditions = ['Plata: 100% avans', 'Livrare: 2 zile', 'Instalare: la livrare'];
  const versions = [
    { savedAt: '2026-12-22T13:30:47.000Z', savedBy: 'Dispecer Test', total: 320.4, products: older },
    { savedAt: '2026-12-22T13:31:45.000Z', savedBy: 'Dispecer Test', total: 2280, products: latest },
  ];
  window.row = row;
  window.fixture = {
    work: {
      id: 'ticket', numarRaport: '000101', clientId: 'client', locationId: 'location', client: 'Client Demo SRL', persoanaContact: 'Contact Demo',
      locatie: 'Sediu Demo', echipament: 'Ușă demo', preluatDispecer: true, preluatDe: 'Dispecer Test', durataInterventie: '02:30', tehnicieni: ['Unu', 'Doi'],
      products: latest, conditiiOferta: conditions, offerVersions: versions, devizProducts: latest, devizVersions: versions,
    },
    client: { id: 'client', nume: 'Client Demo SRL', locatii: [{ id: 'location', nume: 'Sediu Demo', persoaneContact: [{ nume: 'Contact Demo', email: 'contact@example.test' }] }] },
    settings: { 'deviz.baseVisitPrice': 356, 'deviz.laborHourlyPrice': 240 }, role: 'admin', delay: 20, reads: [], writes: [], toasts: [], pdfs: [],
    ...window.changes,
  };
  Object.assign(window.fixture.work, window.workChanges);
  const Tabs = React.lazy(() => import('@/components/ui/tabs').then(({ Tabs, TabsList, TabsTrigger, TabsContent }) => ({ default: () =>
    <Tabs defaultValue="detalii"><TabsList><TabsTrigger value="detalii">Detalii</TabsTrigger><TabsTrigger value="interventie">Intervenție</TabsTrigger></TabsList>
      <TabsContent value="detalii">Detalii tichet</TabsContent><TabsContent value="interventie">Intervenție tichet</TabsContent></Tabs> })));
  // As the ticket page: every change in it gives the editors new props.
  function Page() {
    const [work, setWork] = React.useState(window.fixture.work);
    const { textField, readTicket } = useTicketTexts(work, setWork);
    const [open, setOpen] = React.useState({});
    window.openEditor = kind => setOpen(now => ({ ...now, [kind]: true }));
    window.refreshPage = () => setWork(structuredClone(window.fixture.work));
    const editor = kind => ({ lucrareId: 'ticket', open: !!open[kind], onOpenChange: value => { setOpen(now => ({ ...now, [kind]: value })); if (!value) readTicket('ticket').then(setWork, () => {}); }, presetLocationLabel: 'Sediu Demo — Strada Test 1' });
    return <div style={{ height: 3000, padding: 16 }}>
      <textarea aria-label="Comentarii ofertă" {...textField('comentariiOferta')} />
      <React.Suspense><Tabs /></React.Suspense>
      <OfferEditorDialog {...editor('offer')} initialProducts={work.products || []} />
      <DevizEditorDialog {...editor('deviz')} initialProducts={Array.isArray(work.devizProducts) ? work.devizProducts : []} />
      <Toaster />
    </div>;
  }
  const app = createRoot(document.getElementById('root'));
  window.leavePage = () => app.render(<p>Altă pagină</p>);
  window.enterPage = () => app.render(<Page />);
  window.enterPage();
`

const bundle = await build({
  stdin: { contents: entry, resolveDir: root, loader: 'tsx' },
  bundle: true, write: false, metafile: true, platform: 'browser', format: 'iife', jsx: 'automatic',
  tsconfig: path.join(root, 'tsconfig.json'), define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{ name: 'external-services', setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'mock' } : undefined)
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js', resolveDir: root }))
  } }],
})
const sources = Object.keys(bundle.metafile.inputs).filter(file => /\.tsx?$/.test(file) && !file.includes('node_modules'))
const css = await postcss([tailwind({
  ...loadConfig(path.join(root, 'tailwind.config.ts')),
  content: sources.map(file => ({ raw: readFileSync(path.join(root, file), 'utf8'), extension: 'tsx' })),
})]).process(readFileSync(path.join(root, 'app/globals.css'), 'utf8'), { from: undefined })

const files = { '/app.js': ['text/javascript', bundle.outputFiles[0].text], '/app.css': ['text/css', css.css] }
const server = createServer((request, response) => {
  const [type, body] = files[request.url] || ['text/html', '<!doctype html><html lang="ro"><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>']
  response.setHeader('Content-Type', `${type}; charset=utf-8`)
  response.end(body)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' })
mkdirSync(SHOTS, { recursive: true })

const KINDS = ['offer', 'deviz']
const TITLE = { offer: 'Editor ofertă', deviz: 'Editor deviz' }
const SEND = { offer: 'Trimite ofertă', deviz: 'Trimite deviz' }
const UNSAVED = { offer: 'Salvați modificările înainte de trimiterea ofertei.', deviz: 'Salvați modificările înainte de trimiterea devizului.' }
const NAME = 'Denumire produs sau serviciu'

/** A page with the ticket behind the editors. `work` and `changes` alter the ticket and the simulated services. */
async function ticket({ viewport = DESKTOP, work = {}, changes = {}, sends = {} } = {}) {
  const page = await browser.newPage({ viewport, ...(viewport === PHONE && { isMobile: true, hasTouch: true }) })
  page.problems = []
  page.on('pageerror', error => page.problems.push(error.message))
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) page.problems.push(message.text()) })
  await page.route('**/api/**', route => route.fulfill({ json: { success: true, acceptUrl: 'https://example.test/a', rejectUrl: 'https://example.test/r', messageId: '<test@example.test>' } }))
  // Whether each version left by e-mail: `sends` can be changed while the page is open; null = cannot be read.
  page.sends = sends
  page.sendReads = 0
  await page.route('**/document-sends?*', async route => {
    page.sendReads++
    const answer = page.sends
    await new Promise(resolve => setTimeout(resolve, 30))
    return answer ? route.fulfill({ json: { complete: true, sends: [], ...answer } }) : route.fulfill({ json: {} })
  })
  await page.addInitScript(values => Object.assign(window, values), { changes, workChanges: work })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await page.getByRole('tab', { name: 'Detalii' }).waitFor()
  return page
}

const editor = (page, kind) => page.getByRole('dialog', { name: TITLE[kind], exact: true })
const fixture = (page, read) => page.evaluate(read)
const button = (window_, name) => window_.getByRole('button', { name, exact: true })
/** What this browser keeps for a document that is not saved. */
const kept = (page, kind) => page.evaluate(kind => JSON.parse(localStorage.getItem(`documentDraft:${kind}:ticket`)), kind)

/** Ways to put a window away, each followed by coming back to it. */
const AWAY = {
  '«Închide»': async (page, window_) => { await button(window_, 'Închide').click(); await expect(window_).toHaveCount(0) },
  X: async (page, window_) => { await button(window_, 'Close').click(); await expect(window_).toHaveCount(0) },
  Esc: async (page, window_) => { await window_.getByLabel('Discount (%)').press('Escape'); await expect(window_).toHaveCount(0) },
  'altă pagină': async page => {
    await page.evaluate(() => window.leavePage())
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.evaluate(() => window.enterPage())
    await page.getByRole('tab', { name: 'Detalii' }).waitFor()
  },
}

/** Opens an editor and waits until its data is read and it stopped moving. */
async function open(page, kind) {
  await page.evaluate(kind => window.openEditor(kind), kind)
  const window_ = editor(page, kind)
  await expect(window_.getByText('contact@example.test', { exact: true })).toBeVisible()
  // One that is cancelled, when a button turns on in the meantime, has ended too.
  await window_.evaluate(element => Promise.allSettled(element.getAnimations({ subtree: true }).map(animation => animation.finished)))
  return window_
}

/** Drags the window by its title until its upper edge is at `y` (and its centre at `x`). */
async function drag(page, window_, { x, y }) {
  const box = await window_.boundingBox()
  const from = [box.x + 150, box.y + 12]
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(from[0] + (x == null ? 0 : x - box.x - box.width / 2), from[1] + y - box.y, { steps: 4 })
  await page.mouse.up()
}

/** Where everything that the two windows have in common is. */
const layout = window_ => window_.evaluate((element, names) => {
  const box = node => { const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(' ') }
  const buttons = [...element.querySelectorAll('button')]
  const button = name => buttons.find(node => names[name].includes(node.textContent.trim()))
  const field = name => [...element.querySelectorAll('label')].find(node => node.textContent.startsWith(name)).querySelector('input')
  const text = name => [...element.querySelectorAll('div')].filter(node => node.textContent.startsWith(name)).at(-1)
  return {
    fereastra: box(element),
    titlul: box(element.querySelector('h2')).split(' ').slice(0, 2).join(' '),
    X: box(button('close')),
    salvare: box(button('save')), descarcare: box(button('download')), trimitere: box(button('send')), inchidere: box(button('exit')),
    'TVA, orizontal': box(field('TVA')).split(' ').filter((_, i) => i !== 1).join(' '),
    'Discount, orizontal': box(field('Discount')).split(' ').filter((_, i) => i !== 1).join(' '),
    'totaluri, marginea din dreapta': Math.round(text('Total după discount').getBoundingClientRect().right),
    ...Object.fromEntries(['view', 'version', 'restore'].map(name => [`istoric: ${names[name][0]}`, box(button(name))])),
  }
}, {
  close: ['Close'], save: ['Salvează', 'Începe versiune nouă'], download: ['Descarcă PDF'], send: ['Trimite ofertă', 'Trimite deviz'], exit: ['Închide'],
  view: ['Vizualizează'], version: ['Descarcă'], restore: ['Restaurează'],
})

/** The buttons of the window that a click would not reach, or whose text does not fit. */
const badButtons = window_ => window_.evaluate(element => [...element.querySelectorAll('button')].filter(node => ['Salvează', 'Începe versiune nouă', 'Descarcă PDF', 'Trimite ofertă', 'Trimite deviz', 'Închide', 'Close'].includes(node.textContent.trim())).flatMap(node => {
  const r = node.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
  const seen = r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && (node.contains(hit) || (node.disabled && element.contains(hit)))
  const fits = node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight
  return seen && fits ? [] : [`${node.textContent.trim()}${seen ? '' : ' nu se vede'}${fits ? '' : ' nu încape'}`]
}))

const scenarios = {
  'ferestrele arată la fel: butoanele sunt în aceleași locuri': async () => {
    for (const viewport of [DESKTOP, LAPTOP]) for (const sent of [false, true]) {
      const places = []
      for (const kind of KINDS) {
        const page = await ticket({ viewport, work: sent ? { statusOferta: 'OFERTAT', devizSendCount: 1 } : {} })
        const window_ = await open(page, kind)
        await page.screenshot({ path: path.join(SHOTS, `${kind}-${viewport.width}${sent ? '-trimis' : ''}.png`) })
        expect(await badButtons(window_), `${kind} ${viewport.width}: butoane`).toEqual([])
        places.push(await layout(window_))
        await done(page)
      }
      expect(places[0], `ofertă față de deviz, ${viewport.width}, ${sent ? 'trimise' : 'netrimise'}`).toEqual(places[1])
    }
  },

  'istoricul spune la fiecare versiune dacă a fost trimisă, când, de cine și către cine': async () => {
    const send = (at, changes) => ({ at, status: 'sent', to: ['client@example.test'], by: 'Dispecer Test', versionSavedAt: null, ...changes })
    const V1 = '2026-12-22T13:30:47.000Z', V2 = '2026-12-22T13:31:45.000Z'
    for (const viewport of [DESKTOP, LAPTOP, PHONE]) {
      const places = []
      for (const kind of KINDS) {
        const sent = kind === 'offer' ? 'Trimisă' : 'Trimis', unsent = kind === 'offer' ? 'Netrimisă' : 'Netrimis'
        const page = await ticket({ viewport })
        const rows = window_ => window_.getByRole('button', { name: 'Restaurează' }).locator('xpath=ancestor::div[contains(@class,"p-3")][1]')
        const show = async sends => {
          page.sends = sends
          const window_ = await open(page, kind)
          await expect(window_.getByText('Se verifică trimiterea...')).toHaveCount(0)
          return window_
        }
        const shot = name => page.screenshot({ path: path.join(SHOTS, `trimiteri-${kind}-${viewport.width}-${name}.png`) })
        const close = async window_ => { await button(window_, 'Închide').click(); await expect(window_).toHaveCount(0) }

        // Saved only: the name and the date are of the saving, and nothing left.
        let window_ = await show({})
        await expect(rows(window_).getByText(unsent, { exact: true })).toHaveCount(2)
        await expect(rows(window_).last()).toContainText(`${kind === 'offer' ? 'Salvată' : 'Salvat'} de Dispecer Test • Total: 2280.00 lei`)
        await expect(window_.getByText(sent, { exact: true })).toHaveCount(0)
        await rows(window_).last().scrollIntoViewIfNeeded()
        await shot('netrimis')
        await close(window_)

        // Sent twice, after a failed one; the older version never left.
        window_ = await show({ sends: [
          send('2026-12-23T08:05:00.000Z', { by: 'Alin Ionescu', to: ['client@example.test', 'o.adresa.foarte.lunga.de.contabilitate@client-cu-nume-lung.example.test'] }),
          send('2026-12-22T13:40:00.000Z'), send('2026-12-22T13:39:00.000Z', { status: 'failed' }),
        ] })
        await expect(rows(window_).first().getByText(unsent, { exact: true })).toBeVisible()
        const latest = rows(window_).last().getByRole('listitem')
        await expect(latest).toHaveCount(3)
        await expect(latest.nth(0)).toHaveText(new RegExp(`^\\s*${sent}\\s*23\\.12\\.2026, 10:05 de Alin Ionescu, către client@example\\.test, o\\.adresa\\.foarte\\.lunga`))
        await expect(latest.nth(1)).toContainText('22.12.2026, 15:40 de Dispecer Test, către client@example.test')
        await expect(latest.nth(2)).toContainText('Trimitere eșuată')
        await expect(rows(window_).last().getByText(unsent, { exact: true })).toHaveCount(0)
        await rows(window_).last().scrollIntoViewIfNeeded()
        // Nothing sticks out of the history, however long the address.
        expect(await rows(window_).evaluateAll(list => list.filter(row => row.scrollWidth > row.clientWidth).length), `${kind} ${viewport.width}`).toBe(0)
        expect(await badButtons(window_), `${kind} ${viewport.width}`).toEqual([])
        await shot('trimis')
        if (viewport !== PHONE) places.push(await layout(window_))
        await close(window_)

        // Without an author, unfinished, before the kept versions, and sends that were not recorded.
        window_ = await show({ complete: false, sends: [send('2026-12-22T14:00:00.000Z', { by: null, versionSavedAt: V1 }), send('2026-12-22T13:31:00.000Z', { status: 'pending' }), send('2026-11-02T09:00:00.000Z')] })
        await expect(rows(window_).first()).toContainText('16:00, expeditor neînregistrat, către client@example.test')
        await expect(rows(window_).first()).toContainText('Trimitere neconfirmată')
        await expect(rows(window_).last()).toContainText('Fără date despre trimitere')
        await expect(window_.getByText(unsent, { exact: true })).toHaveCount(0)
        await expect(window_.getByText('Trimiteri dinaintea versiunilor păstrate')).toBeVisible()
        await rows(window_).last().scrollIntoViewIfNeeded()
        await shot('vechi')
        await close(window_)

        // Not known is never told as unsent.
        window_ = await show(null)
        await expect(window_.getByText('Nu s-a putut verifica trimiterea.')).toBeVisible()
        await expect(window_.getByText(unsent, { exact: true })).toHaveCount(0)
        await shot('eroare')
        page.sends = { sends: [send('2026-12-22T14:00:00.000Z', { versionSavedAt: V2 })] }
        await button(window_, 'Reîncearcă').click()
        await expect(rows(window_).last().getByText(sent, { exact: true })).toBeVisible()
        await expect(window_.getByText('Nu s-a putut verifica trimiterea.')).toHaveCount(0)
        await done(page)
      }
      expect(places[0], `ofertă față de deviz, ${viewport.width}`).toEqual(places[1])
    }
  },

  'trimis din editor: istoricul arată pe loc trimiterea sau eșecul ei, iar versiunea nouă e netrimisă': async () => {
    for (const kind of KINDS) {
      const sent = kind === 'offer' ? 'Trimisă' : 'Trimis', unsent = kind === 'offer' ? 'Netrimisă' : 'Netrimis'
      const page = await ticket()
      const mails = []
      let refused = true
      await page.route('**/api/users/invite', route => {
        const mail = route.request().postDataJSON()
        mails.push(mail)
        const entry = { at: new Date().toISOString(), status: refused ? 'failed' : 'sent', to: mail.to, by: 'Dispecer Test', versionSavedAt: mail.versionSavedAt ?? null }
        page.sends = { sends: [entry, ...(page.sends.sends || [])] }
        return refused ? route.fulfill({ status: 500, json: { error: 'Eroare trimitere email' } }) : route.fulfill({ json: { success: true, messageId: '<test@example.test>' } })
      })
      const window_ = await open(page, kind)
      const latest = window_.getByRole('button', { name: 'Restaurează' }).last().locator('xpath=ancestor::div[contains(@class,"p-3")][1]')
      await expect(latest.getByText(unsent, { exact: true })).toBeVisible()
      await button(window_, SEND[kind]).click()
      await expect(latest.getByText('Trimitere eșuată')).toBeVisible()
      await expect(latest.getByText(sent, { exact: true })).toHaveCount(0)
      refused = false
      await button(window_, SEND[kind]).click()
      await expect(latest.getByText(sent, { exact: true })).toBeVisible()
      await expect(latest.getByRole('listitem')).toHaveCount(2)
      if (kind === 'deviz') expect(mails.at(-1).versionSavedAt).toBe('2026-12-22T13:31:45.000Z')
      expect(page.sendReads).toBe(3)
      if (kind === 'offer') await button(window_, 'Începe versiune nouă').click()
      await window_.getByPlaceholder(NAME).last().fill('Altă piesă')
      await button(window_, 'Salvează').click()
      await expect(window_.getByRole('button', { name: 'Restaurează' })).toHaveCount(3)
      await expect(latest.getByText(unsent, { exact: true })).toBeVisible()
      page.problems = page.problems.filter(text => !/500|Trimitere ofertă eșuată|Eroare la trimiterea devizului/.test(text))
      await done(page)
    }
  },

  'butoanele rămân pe ecran cu multe rânduri și nu se mută': async () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, name: `Poziția ${i + 1}`, um: 'buc', quantity: 1, price: 10, total: 10 }))
    for (const kind of KINDS) {
      const page = await ticket({ viewport: LAPTOP, work: { products: many, devizProducts: many } })
      const window_ = await open(page, kind)
      const before = await layout(window_)
      expect(await badButtons(window_)).toEqual([])
      await window_.getByText('Subtotal:').scrollIntoViewIfNeeded()
      await window_.getByRole('button', { name: 'Adaugă produs' }).click()
      const after = await layout(window_)
      for (const name of ['fereastra', 'salvare', 'descarcare', 'trimitere', 'inchidere', 'X']) expect(after[name], `${kind}: ${name}`).toBe(before[name])
      expect(await badButtons(window_)).toEqual([])
      await done(page)
    }
  },

  'mesajele aplicației nu acoperă butoanele': async () => {
    for (const viewport of [DESKTOP, LAPTOP]) for (const kind of KINDS) {
      const page = await ticket({ viewport })
      const window_ = await open(page, kind)
      await window_.getByPlaceholder('Denumire produs sau serviciu').first().fill('Modificat')
      await window_.getByRole('button', { name: kind === 'deviz' ? 'Salvează' : 'Descarcă PDF', exact: true }).click()
      const message = page.getByText(kind === 'deviz' ? 'Deviz salvat' : 'Previzualizare descărcată', { exact: true })
      await expect(message).toBeVisible()
      await page.waitForTimeout(400)
      await expect(message).toBeVisible()
      expect(await badButtons(window_), `${kind} ${viewport.width}`).toEqual([])
      await done(page)
    }
  },

  'fereastra plutește: pagina din spate se vede, se derulează și se folosește': async () => {
    for (const kind of KINDS) {
      const page = await ticket()
      const window_ = await open(page, kind)
      expect(await page.evaluate(() => [...document.querySelectorAll('.fixed.inset-0')].length), `${kind}: fundal întunecat`).toBe(0)
      await drag(page, window_, { y: 500 })
      expect(Math.round((await window_.boundingBox()).y), `${kind}: fereastra se trage de titlu`).toBe(500)
      await page.getByLabel('Comentarii ofertă').click()
      await page.keyboard.type('Scris în pagină')
      await page.getByRole('tab', { name: 'Intervenție' }).click()
      await expect(page.getByText('Intervenție tichet')).toBeVisible()
      await expect(window_).toBeVisible()
      const scrolled = () => page.getByRole('tablist').evaluate(element => Math.round(element.getBoundingClientRect().y))
      const start = await scrolled()
      await page.mouse.wheel(0, 200)
      await expect.poll(scrolled, `${kind}: derularea paginii`).toBe(start - 200)
      // At its end, scrolling the window does not scroll the page.
      await page.mouse.move(400, 700)
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 2000)
      await page.waitForTimeout(150)
      expect(await scrolled(), `${kind}: derularea ferestrei mută pagina`).toBe(start - 200)
      await done(page)
    }
  },

  'rândurile nesalvate rămân când pagina din spate se schimbă': async () => {
    for (const kind of KINDS) for (const saved of [true, false]) {
      // Without saved rows the page gives the editors a new empty list at each of its changes.
      const page = await ticket({ work: saved ? {} : { products: null, devizProducts: null, offerVersions: [], devizVersions: [] } })
      const window_ = await open(page, kind)
      await window_.getByRole('button', { name: 'Adaugă produs' }).click()
      const name = window_.getByPlaceholder('Denumire produs sau serviciu').last()
      await name.fill('Rând nesalvat')
      const count = await window_.getByPlaceholder('Denumire produs sau serviciu').count()
      const same = async when => {
        await page.waitForTimeout(150)
        expect(await window_.getByPlaceholder('Denumire produs sau serviciu').count(), `${kind}: ${when}`).toBe(count)
        await expect(name, `${kind}: ${when}`).toHaveValue('Rând nesalvat')
      }
      await drag(page, window_, { y: 500 })
      await page.getByLabel('Comentarii ofertă').fill('text')
      await same('după ce scrii în pagină')
      await page.evaluate(() => { window.fixture.work.comentariiOferta = 'alt utilizator'; window.fixture.work.devizProducts &&= [...window.fixture.work.devizProducts]; window.refreshPage() })
      await same('după ce tichetul se schimbă')
      await done(page)
    }
  },

  'ce nu e salvat se regăsește după închidere și după plecarea de pe tichet': async () => {
    for (const kind of KINDS) {
      const page = await ticket()
      // The offer used to keep here a copy of every ticket looked at.
      await page.evaluate(() => { localStorage.setItem('offerDraft:ticket', '{"products":[]}'); localStorage.setItem('offerDraft:altul', '{"products":[]}') })
      let window_ = await open(page, kind)
      const names = window_.getByPlaceholder(NAME)
      await expect(names).toHaveCount(3)
      await expect(window_.getByText(UNSAVED[kind])).toHaveCount(0)
      expect(await page.evaluate(() => Object.keys(localStorage)), `${kind}: nimic păstrat fără să se fi scris ceva`).toEqual([])
      await names.last().fill('Rând nesalvat')
      await window_.getByLabel('Discount (%)').fill('12,5')
      await window_.getByLabel('Discount (%)').blur()
      if (kind === 'offer') await window_.getByLabel('Termen de livrare').fill('10 zile')
      const total = await window_.getByText('Total după discount:').textContent()
      for (const [how, away] of Object.entries(AWAY)) {
        const before = (await fixture(page, () => window.fixture.toasts)).length
        await away(page, window_)
        const messages = (await fixture(page, () => window.fixture.toasts)).slice(before)
        expect(messages, `${kind}, ${how}: mesajul`).toEqual(how === 'altă pagină' ? [] : ['Modificări nesalvate'])
        window_ = await open(page, kind)
        await expect(names, `${kind}, ${how}`).toHaveCount(3)
        await expect(names.last(), `${kind}, ${how}`).toHaveValue('Rând nesalvat')
        await expect(window_.getByLabel('Discount (%)'), `${kind}, ${how}`).toHaveValue('12.5')
        await expect(window_.getByText('Total după discount:')).toHaveText(total)
        if (kind === 'offer') await expect(window_.getByLabel('Termen de livrare'), how).toHaveValue('10 zile')
        await expect(window_.getByText(UNSAVED[kind])).toBeVisible()
        await expect(button(window_, SEND[kind])).toBeDisabled()
      }
      expect((await fixture(page, () => window.fixture.writes)), `${kind}: nimic scris pe tichet`).toEqual([])
      // Saved, it is no longer kept here, and it is what the window shows from now on.
      await button(window_, 'Salvează').click()
      await expect(button(window_, SEND[kind])).toBeEnabled()
      await expect(window_.getByText(UNSAVED[kind])).toHaveCount(0)
      await expect(button(window_, 'Renunță la modificări')).toHaveCount(0)
      expect(await kept(page, kind)).toBe(null)
      for (const [how, away] of Object.entries(AWAY)) {
        const before = (await fixture(page, () => window.fixture.toasts)).length
        await away(page, window_)
        expect((await fixture(page, () => window.fixture.toasts)).slice(before), `${kind}, salvat, ${how}`).toEqual([])
        window_ = await open(page, kind)
        await expect(names.last(), `${kind}, salvat, ${how}`).toHaveValue('Rând nesalvat')
        await expect(window_.getByText(UNSAVED[kind])).toHaveCount(0)
        await expect(button(window_, SEND[kind])).toBeEnabled()
      }
      await done(page)
    }
  },

  'informațiile suplimentare ale ofertei: păstrate, în PDF, în e-mail și lângă termeni; numărul tichetului deschide raportul': async () => {
    const text = 'Acces pe poarta <2>\nPersoană: Ion & Ana'
    const page = await ticket()
    const sent = []
    await page.route('**/api/**', route => {
      sent.push([new URL(route.request().url()).pathname, route.request().postDataJSON()])
      return route.fulfill({ json: { success: true, acceptUrl: 'https://example.test/a', rejectUrl: 'https://example.test/r', reportUrl: 'https://example.test/raport?a=1&t=2' } })
    })
    // What an older version of this window left in the browser has no such field.
    await page.evaluate(() => localStorage.setItem('documentDraft:offer:ticket', JSON.stringify({ versions: 2, content: { termsDelivery: '10 zile' } })))
    let window_ = await open(page, 'offer')
    const info = window_.getByLabel('Informații suplimentare (opțional)')
    const calm = async when => {
      await expect(info, when).toHaveValue(text)
      await expect(window_.getByText(UNSAVED.offer), when).toHaveCount(0)
      await expect(button(window_, SEND.offer), when).toBeEnabled()
    }
    await expect(info).toHaveValue('')
    await expect(window_.getByLabel('Termen de livrare')).toHaveValue('10 zile')
    await info.fill(text)
    await window_.getByLabel('Termen de instalare').fill('mâine')
    // It stands right under the installation term.
    expect((await info.boundingBox()).y).toBeGreaterThan((await window_.getByLabel('Termen de instalare').boundingBox()).y)
    await page.screenshot({ path: path.join(SHOTS, 'offer-informatii.png') })
    const rows = ['Plata: 100% avans', 'Livrare: 10 zile', 'Instalare: mâine', `Informații suplimentare: ${text}`]
    // The PDF that is looked at before saving has what is on the screen, not the older terms of the ticket.
    await button(window_, 'Descarcă PDF').click()
    await expect.poll(() => fixture(page, () => window.fixture.pdfs.at(-1)?.conditions)).toEqual(rows)
    for (const [how, away] of Object.entries(AWAY)) {
      await away(page, window_)
      window_ = await open(page, 'offer')
      await expect(info, how).toHaveValue(text)
      await expect(window_.getByText(UNSAVED.offer), how).toBeVisible()
    }
    await button(window_, 'Salvează').click()
    await calm('după salvare')
    const work = await fixture(page, () => window.fixture.work)
    expect(work.conditiiOferta).toEqual(rows)
    expect(work.offerVersions.at(-1).conditions).toEqual(rows)
    for (const [how, away] of Object.entries(AWAY)) {
      await away(page, window_)
      window_ = await open(page, 'offer')
      await calm(how)
    }
    await button(window_, SEND.offer).click()
    await expect.poll(() => sent.some(([url]) => url === '/api/users/invite')).toBe(true)
    expect(sent.find(([url]) => url === '/api/offer')[1].snapshot.conditions).toEqual(rows)
    expect(await fixture(page, () => window.fixture.pdfs.at(-1).conditions)).toEqual(rows)
    const { html } = sent.find(([url]) => url === '/api/users/invite')[1]
    writeFileSync(path.join(SHOTS, 'email-oferta.html'), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${html}`)
    const mail = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html'), link = doc.querySelector('p a')
      doc.querySelectorAll('br').forEach(br => br.replaceWith('\n'))
      return { rows: [...doc.querySelectorAll('li')].map(li => li.textContent), number: link.textContent, href: link.getAttribute('href'), text: doc.body.textContent }
    }, html)
    expect(mail.rows).toEqual(rows)
    expect([mail.number, mail.href]).toEqual(['000101', 'https://example.test/raport?a=1&t=2'])
    // After the table, before the client is asked for an answer.
    expect(mail.text.indexOf('Total fără TVA')).toBeLessThan(mail.text.indexOf('Termeni și condiții:'))
    expect(mail.text.indexOf('Informații suplimentare:')).toBeLessThan(mail.text.indexOf('Vă rugăm să ne transmiteți'))
    // Emptied in the next version, it leaves no row behind.
    await button(window_, 'Începe versiune nouă').click()
    await expect(info).toHaveValue(text)
    await info.fill(' ')
    await button(window_, 'Salvează').click()
    await expect.poll(() => fixture(page, () => window.fixture.work.conditiiOferta)).toEqual(rows.slice(0, 3))
    await done(page)
  },

  'salvat și redeschis: nimic nesalvat, trimiterea pornită, iar a doua salvare a ofertei nu adaugă o versiune': async () => {
    const file = { id: 'fisier-de-proba', filename: 'Fișă tehnică.pdf', size: 1000, contentType: 'application/pdf' }
    for (const kind of KINDS) {
      const page = await ticket({ work: { emailAttachments: [file] } })
      let window_ = await open(page, kind)
      const names = window_.getByPlaceholder(NAME)
      const state = () => page.evaluate(kind => ({ versions: window.fixture.work[kind === 'offer' ? 'offerVersions' : 'devizVersions'].length, writes: window.fixture.writes.length, toasts: window.fixture.toasts }), kind)
      const calm = async when => {
        await expect(names.last(), `${kind}, ${when}`).toHaveValue('Cabluri noi')
        await expect(window_.getByText(UNSAVED[kind]), `${kind}, ${when}`).toHaveCount(0)
        await expect(button(window_, 'Renunță la modificări'), `${kind}, ${when}`).toHaveCount(0)
        await expect(button(window_, SEND[kind]), `${kind}, ${when}`).toBeEnabled()
        expect(await kept(page, kind), `${kind}, ${when}`).toBe(null)
      }
      await names.last().fill('Cabluri noi')
      // A space typed at the end of a term is saved with it, but is not read back.
      if (kind === 'offer') await window_.getByLabel('Termen de livrare').fill('10 zile ')
      await button(window_, 'Salvează').click()
      await calm('după salvare')
      const saved = await state()
      expect(saved.versions).toBe(3)
      for (const [how, away] of Object.entries(AWAY)) {
        await away(page, window_)
        window_ = await open(page, kind)
        await calm(how)
        if (kind === 'offer') {
          await button(window_, 'Salvează').click()
          await expect.poll(async () => (await state()).toasts.at(-1), how).toBe('Oferta este deja salvată')
          await calm(`${how}, salvat din nou`)
          // While a message is on the screen, Esc closes the message, not the window.
          await page.locator('[toast-close]').click()
          await expect(page.getByText('Oferta este deja salvată', { exact: true })).toHaveCount(0)
        }
        expect(await state(), `${kind}, ${how}`).toMatchObject({ versions: 3, writes: saved.writes })
      }
      // A change made and taken back leaves nothing to save; one that stays adds a single version.
      await names.last().fill('Altceva')
      await expect(window_.getByText(UNSAVED[kind])).toBeVisible()
      await names.last().fill('Cabluri noi')
      await calm('schimbat și pus la loc')
      await names.last().fill('Cabluri groase')
      await expect(button(window_, SEND[kind])).toBeDisabled()
      await button(window_, 'Salvează').click()
      await expect(button(window_, SEND[kind])).toBeEnabled()
      expect(await state()).toMatchObject({ versions: 4, writes: saved.writes + 1 })
      await done(page)
    }
  },

  'rândurile și versiunile vechi, fără id și total, se deschid fără nimic de salvat': async () => {
    const products = [{ name: 'Deplasare', um: 'buc', quantity: 1, price: 356 }, { name: 'Manopera', um: 'ore', quantity: 4, price: 240 }]
    const versions = [{ savedAt: '2026-01-10T08:00:00.000Z', savedBy: 'Dispecer Test', total: 1316, products }]
    for (const kind of KINDS) {
      const page = await ticket({ work: { products, offerVersions: versions, devizProducts: products, devizVersions: versions } })
      const window_ = await open(page, kind)
      await expect(window_.getByText('Subtotal:')).toHaveText('Subtotal: 1316.00 lei')
      await expect(window_.getByText(UNSAVED[kind]), kind).toHaveCount(0)
      await expect(button(window_, SEND[kind]), kind).toBeEnabled()
      await AWAY.X(page, window_)
      expect(await fixture(page, () => [window.fixture.toasts, window.fixture.writes]), kind).toEqual([[], []])
      // Until the ticket is read, the rows of the page behind are shown, still without ids.
      page.problems = page.problems.filter(problem => !problem.startsWith('Each child in a list should have a unique "key"'))
      await done(page)
    }
  },

  'oferta trimisă și redeschisă: se poate retrimite, iar «Începe versiune nouă» fără nicio schimbare o lasă înghețată': async () => {
    const page = await ticket({ work: { statusOferta: 'OFERTAT' } })
    for (const [how, away] of Object.entries(AWAY)) {
      let window_ = await open(page, 'offer')
      await expect(window_.getByText('Oferta trimisă este înghețată. Creați o versiune nouă pentru modificări.'), how).toBeVisible()
      await expect(window_.getByText(UNSAVED.offer), how).toHaveCount(0)
      // The archive rules may ask for the same offer to be sent again („Retrimite oferta”).
      await expect(button(window_, SEND.offer), how).toBeEnabled()
      // Esc is pressed in a field that a frozen offer keeps closed.
      await button(window_, 'Începe versiune nouă').click()
      await expect(window_.getByLabel('Denumire 1')).toBeEnabled()
      await expect(button(window_, SEND.offer), how).toBeDisabled()
      await away(page, window_)
      expect(await kept(page, 'offer'), how).toBe(null)
    }
    expect(await fixture(page, () => [window.fixture.toasts, window.fixture.writes])).toEqual([[], []])
    await done(page)
  },

  'comentariul scris în pagină rămâne pe ecran când tichetul se recitește, la închiderea ferestrei': async () => {
    const page = await ticket()
    const comment = page.getByLabel('Comentarii ofertă')
    const delay = value => page.evaluate(value => { window.fixture.delay = value }, value)
    const stays = async (text, when) => {
      for (const end = Date.now() + 700; Date.now() < end; await page.waitForTimeout(20)) expect(await comment.inputValue(), when).toBe(text)
      await comment.blur()
      await expect.poll(() => fixture(page, () => window.fixture.work.comentariiOferta), when).toBe(text)
    }
    for (const kind of KINDS) {
      let window_ = await open(page, kind)
      await comment.fill(`Client grăbit, ${kind}`)
      await delay(150)
      await button(window_, 'Închide').click()
      await stays(`Client grăbit, ${kind}`, `${kind}: același clic iese din câmp și închide fereastra`)

      for (const when of ['încă se scrie', 'scris și salvat']) {
        await delay(20)
        window_ = await open(page, kind)
        await delay(300)
        await button(window_, 'Închide').click()
        await delay(20)
        await comment.fill(`${kind}, ${when}`)
        if (when === 'scris și salvat') await comment.blur()
        await stays(`${kind}, ${when}`, `${kind}: ${when} cât se recitește tichetul`)
      }
    }
    await done(page)
  },

  'ce nu e salvat rămâne și după reîncărcarea paginii': async () => {
    for (const kind of KINDS) {
      const page = await ticket()
      let window_ = await open(page, kind)
      await button(window_, 'Adaugă produs').click()
      await window_.getByPlaceholder(NAME).last().pressSequentially('Rând nou')
      await page.reload()
      await page.getByRole('tab', { name: 'Detalii' }).waitFor()
      window_ = await open(page, kind)
      await expect(window_.getByPlaceholder(NAME)).toHaveCount(4)
      await expect(window_.getByPlaceholder(NAME).last()).toHaveValue('Rând nou')
      // Undone by hand, there is nothing left to keep.
      await window_.locator('tbody tr').last().getByRole('button').click()
      await expect(window_.getByText(UNSAVED[kind])).toHaveCount(0)
      expect(await kept(page, kind)).toBe(null)
      await done(page)
    }
  },

  'fișierele atașate la ofertă se regăsesc și ele': async () => {
    const file = { id: 'fisier-de-proba', filename: 'Fișă tehnică.pdf', size: 1000, contentType: 'application/pdf' }
    const page = await ticket({ work: { emailAttachments: [file] } })
    let window_ = await open(page, 'offer')
    await button(window_, 'Elimină Fișă tehnică.pdf').click()
    await AWAY['«Închide»'](page, window_)
    window_ = await open(page, 'offer')
    await expect(button(window_, 'Fișă tehnică.pdf')).toHaveCount(0)
    page.on('dialog', dialog => dialog.accept())
    await button(window_, 'Renunță la modificări').click()
    await expect(button(window_, 'Fișă tehnică.pdf')).toBeVisible()
    await done(page)
  },

  '«Renunță la modificări» și «Restaurează» întreabă întâi': async () => {
    for (const kind of KINDS) {
      const page = await ticket()
      const window_ = await open(page, kind)
      const names = window_.getByPlaceholder(NAME), questions = []
      let answer = false
      page.on('dialog', dialog => { questions.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss() })
      await expect(button(window_, 'Renunță la modificări')).toHaveCount(0)
      await names.last().fill('Rând nesalvat')
      await button(window_, 'Renunță la modificări').click()
      await button(window_, 'Restaurează').first().click()
      await expect(names.last()).toHaveValue('Rând nesalvat')
      expect(await fixture(page, () => window.fixture.writes)).toEqual([])
      answer = true
      await button(window_, 'Renunță la modificări').click()
      await expect(names.last()).toHaveValue('Cabluri')
      await expect(window_.getByText(UNSAVED[kind])).toHaveCount(0)
      await expect(button(window_, SEND[kind])).toBeEnabled()
      expect(await kept(page, kind)).toBe(null)
      expect(questions).toEqual(Array(3).fill('Renunțați la modificările nesalvate?'))
      // With nothing to lose, no question; the version put back is on the ticket, not only here.
      await button(window_, 'Restaurează').first().click()
      await expect(names).toHaveCount(1)
      expect(questions).toHaveLength(3)
      expect(await kept(page, kind)).toBe(null)
      await expect(button(window_, SEND[kind])).toBeDisabled()
      await done(page)
    }
  },

  'versiunea salvată între timp de altcineva are întâietate': async () => {
    for (const kind of KINDS) {
      const page = await ticket()
      let window_ = await open(page, kind)
      const names = window_.getByPlaceholder(NAME)
      await names.last().fill('Rând depășit')
      await AWAY['«Închide»'](page, window_)
      await page.evaluate(kind => {
        const { work } = window.fixture, products = [window.row('n', 'Rândul altui coleg', 1, 10)]
        const versions = kind === 'offer' ? 'offerVersions' : 'devizVersions'
        work[kind === 'offer' ? 'products' : 'devizProducts'] = products
        work[versions] = [...work[versions], { savedAt: '2026-12-23T08:00:00.000Z', savedBy: 'Alt coleg', total: 10, products }]
      }, kind)
      window_ = await open(page, kind)
      await expect(names).toHaveValue('Rândul altui coleg')
      await expect(page.getByText('S-a salvat o versiune mai nouă', { exact: true })).toBeVisible()
      await expect(window_.getByText(UNSAVED[kind])).toHaveCount(0)
      expect(await kept(page, kind)).toBe(null)
      await done(page)
    }
  },

  'oferta trimisă: versiunea nouă nesalvată se regăsește, iar renunțarea o îngheață la loc': async () => {
    const page = await ticket({ work: { statusOferta: 'OFERTAT' } })
    const FROZEN = 'Oferta trimisă este înghețată. Creați o versiune nouă pentru modificări.'
    let window_ = await open(page, 'offer')
    const names = window_.getByPlaceholder(NAME)
    await button(window_, 'Începe versiune nouă').click()
    await names.last().fill('Rând din versiunea nouă')
    await AWAY['altă pagină'](page, window_)
    window_ = await open(page, 'offer')
    await expect(names.last()).toHaveValue('Rând din versiunea nouă')
    await expect(names.last()).toBeEnabled()
    await expect(window_.getByText(FROZEN)).toHaveCount(0)
    await expect(button(window_, 'Salvează')).toBeEnabled()
    await expect(button(window_, SEND.offer)).toBeDisabled()
    page.on('dialog', dialog => dialog.accept())
    await button(window_, 'Renunță la modificări').click()
    await expect(window_.getByText(FROZEN)).toBeVisible()
    await expect(names.last()).toHaveValue('Cabluri')
    await expect(names.last()).toBeDisabled()
    await done(page)
  },

  'devizul nou: după renunțare revin rândurile calculate din raport': async () => {
    const page = await ticket({ work: { products: [], devizProducts: null, devizVersions: [] } })
    let window_ = await open(page, 'deviz')
    const total = window_.getByText('Subtotal:')
    await expect(total).toHaveText('Subtotal: 1316.00 lei')
    await window_.locator('tbody tr').first().getByRole('button').click()
    await expect(total).toHaveText('Subtotal: 960.00 lei')
    await AWAY.X(page, window_)
    window_ = await open(page, 'deviz')
    await expect(total).toHaveText('Subtotal: 960.00 lei')
    await expect(window_.getByText(UNSAVED.deviz)).toBeVisible()
    page.on('dialog', dialog => dialog.accept())
    await button(window_, 'Renunță la modificări').click()
    await expect(total).toHaveText('Subtotal: 1316.00 lei')
    await done(page)
  },

  'tichetul nu se poate citi: nu se scrie peste ce nu se știe': async () => {
    for (const kind of KINDS) {
      const page = await ticket({ changes: { offline: true } })
      await page.evaluate(kind => window.openEditor(kind), kind)
      const window_ = editor(page, kind)
      await expect(page.getByText('Eroare încărcare', { exact: true })).toBeVisible()
      await expect(window_.getByPlaceholder(NAME).first()).toBeDisabled()
      for (const name of ['Salvează', 'Descarcă PDF', SEND[kind], 'Adaugă produs']) await expect(button(window_, name), `${kind}: ${name}`).toBeDisabled()
      await AWAY['«Închide»'](page, window_)
      await page.evaluate(() => { window.fixture.offline = false })
      await open(page, kind)
      await expect(window_.getByPlaceholder(NAME).first()).toBeEnabled()
      await done(page)
    }
  },

  'ambele deschise: se lucrează în cea atinsă, Esc o închide doar pe ea': async () => {
    const page = await ticket()
    const offer = await open(page, 'offer')
    await drag(page, offer, { x: 500, y: 150 })
    const deviz = await open(page, 'deviz')
    const onTop = () => page.evaluate(() => document.elementFromPoint(900, 600).closest('[role=dialog]').querySelector('h2').textContent)
    expect(await onTop(), 'ultima deschisă e deasupra').toBe(TITLE.deviz)
    await drag(page, deviz, { x: 1100, y: 250 })
    await page.mouse.click(120, 170)
    expect(await onTop(), 'cea atinsă vine deasupra').toBe(TITLE.offer)
    await page.screenshot({ path: path.join(SHOTS, 'ambele.png') })
    // Coming back from another program leaves the cursor where it was, not in the other table.
    await deviz.getByPlaceholder('Denumire produs sau serviciu').first().focus()
    await offer.getByLabel('Termen de livrare').click()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(await page.evaluate(() => document.activeElement.getAttribute('aria-label'))).toBe('Termen de livrare')
    await page.getByLabel('Comentarii ofertă').focus()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(await page.evaluate(() => document.activeElement.getAttribute('aria-label'))).toBe('Comentarii ofertă')
    // Esc in the page closes nothing; in a window, only that window.
    await page.keyboard.press('Escape')
    await page.waitForTimeout(100)
    await expect(offer).toBeVisible()
    await expect(deviz).toBeVisible()
    await offer.getByLabel('Termen de livrare').focus()
    await page.keyboard.press('Escape')
    await expect(offer).toHaveCount(0)
    await expect(deviz).toBeVisible()
    await deviz.getByRole('button', { name: 'Close' }).click()
    await expect(deviz).toHaveCount(0)
    await done(page)
  },

  'la deschidere se vede începutul, nu un câmp din mijloc': async () => {
    for (const kind of KINDS) {
      const page = await ticket({ viewport: LAPTOP, work: { statusOferta: 'OFERTAT' } })
      const window_ = await open(page, kind)
      expect(await window_.evaluate(element => [...element.querySelectorAll('*')].map(node => node.scrollTop).filter(Boolean)), `${kind}: derulat la deschidere`).toEqual([])
      await expect(window_.getByText('Calcul costuri pentru remediere')).toBeInViewport()
      await done(page)
    }
  },

  'devizul trimite ce se vede: modificările se salvează întâi': async () => {
    const page = await ticket()
    const window_ = await open(page, 'deviz')
    const send = window_.getByRole('button', { name: SEND.deviz, exact: true }), save = window_.getByRole('button', { name: 'Salvează', exact: true })
    await expect(send).toBeEnabled()
    await expect(window_.getByText(UNSAVED.deviz)).toHaveCount(0)
    await window_.getByPlaceholder('Denumire produs sau serviciu').last().fill('Cabluri noi')
    await expect(send).toBeDisabled()
    await expect(window_.getByText(UNSAVED.deviz)).toBeVisible()
    await save.click()
    await expect(send).toBeEnabled()
    await window_.getByLabel('Discount (%)').fill('10')
    await window_.getByLabel('Discount (%)').blur()
    await expect(window_.getByText('Discount: -10%')).toBeVisible()
    await expect(window_.getByText('Total după discount: 2052.00 lei')).toBeVisible()
    await expect(send).toBeDisabled()
    await save.click()
    await expect(send).toBeEnabled()
    // An older version put back on the screen is not the last saved one.
    await window_.getByRole('button', { name: 'Restaurează' }).first().click()
    await expect(window_.getByPlaceholder('Denumire produs sau serviciu')).toHaveCount(1)
    await expect(send).toBeDisabled()
    await save.click()
    await expect(send).toBeEnabled()
    await send.click()
    await expect(window_.getByText('Status: success')).toBeVisible()
    await expect.poll(() => fixture(page, () => window.fixture.toasts)).toContain('Deviz trimis')
    const state = await fixture(page, () => window.fixture)
    expect(state.pdfs.at(-1).products).toEqual([{ name: 'Deplasare', quantity: 1, price: 356 }])
    expect(state.pdfs.at(-1).adjustmentPercent).toBe(10)
    expect(state.work.devizVersions).toHaveLength(5)
    expect(state.work.devizSendCount).toBe(1)
    await done(page)
  },

  'versiunile devizului se descarcă din istoric, ca la ofertă': async () => {
    const page = await ticket()
    const window_ = await open(page, 'deviz')
    const download = page.waitForEvent('download')
    await window_.getByRole('button', { name: 'Descarcă', exact: true }).first().click()
    await expect(window_.getByRole('button', { name: 'Se descarcă...' })).toHaveCount(1)
    expect((await download).suggestedFilename()).toBe('Deviz #000101-DEV1.pdf')
    const state = await fixture(page, () => window.fixture)
    expect(state.pdfs).toHaveLength(1)
    expect(state.pdfs[0]).toMatchObject({ products: [{ name: 'Deplasare', quantity: 1, price: 356 }], adjustmentPercent: 10, preparedAt: '22.12.2026', preparedBy: 'Dispecer Test' })
    expect(state.writes).toEqual([])
    await done(page)
  },

  '«Descarcă PDF» din ofertă: ce e pe ecran, iar după trimitere ultima versiune': async () => {
    const page = await ticket()
    const window_ = await open(page, 'offer')
    await window_.getByLabel('Denumire 1').fill('Deplasare modificată')
    let download = page.waitForEvent('download')
    await window_.getByRole('button', { name: 'Descarcă PDF' }).click()
    expect((await download).suggestedFilename()).toBe('Oferta #000101-OF3 previzualizare.pdf')
    expect((await fixture(page, () => window.fixture.pdfs)).at(-1).products[0].name).toBe('Deplasare modificată')
    await expect(window_.getByText(UNSAVED.offer)).toBeVisible()
    await window_.getByRole('button', { name: 'Salvează', exact: true }).click()
    await window_.getByRole('button', { name: SEND.offer, exact: true }).click()
    await expect(window_.getByText('Oferta trimisă este înghețată. Creați o versiune nouă pentru modificări.')).toBeVisible()
    await expect(window_.getByText(UNSAVED.offer)).toHaveCount(0)
    download = page.waitForEvent('download')
    await window_.getByRole('button', { name: 'Descarcă PDF' }).click()
    expect((await download).suggestedFilename()).toBe('Oferta #000101-OF3.pdf')
    expect((await fixture(page, () => window.fixture.pdfs)).at(-1).products[0].name).toBe('Deplasare modificată')
    await window_.getByRole('button', { name: 'Începe versiune nouă' }).click()
    await expect(window_.getByLabel('Denumire 1')).toBeEnabled()
    await expect(window_.getByRole('button', { name: 'Salvează', exact: true })).toBeEnabled()
    await done(page)
  },

  'numărul e al versiunii salvate, la fel în istoric, pe document și în e-mail, oricâte trimiteri': async () => {
    for (const kind of KINDS) {
      const label = version => `${kind === 'offer' ? 'OF' : 'DEV'}${version}`, file = version => `${kind === 'offer' ? 'Oferta' : 'Deviz'} #002638-${label(version)}.pdf`
      const page = await ticket({ work: { nrLucrare: '#002638', numarRaport: '', offerSendCount: 6, devizSendCount: 6 } })
      const mails = []
      page.on('request', request => { if (request.url().endsWith('/api/users/invite')) mails.push(request.postDataJSON()) })
      const send = async times => {
        const window_ = await open(page, kind)
        await button(window_, SEND[kind]).click()
        await expect.poll(() => mails.length).toBe(times)
        await expect(window_.getByText('Status: success')).toBeVisible()
        await button(window_, 'Închide').click()
        await expect(window_).toHaveCount(0)
      }
      let window_ = await open(page, kind)
      for (const version of [1, 2]) await expect(window_.getByText(new RegExp(`^${label(version)} · 22\\.12\\.2026`))).toHaveCount(1)
      let download = page.waitForEvent('download')
      await button(window_, 'Descarcă PDF').click()
      expect((await download).suggestedFilename()).toBe(file(2))
      await expect(button(window_, 'Închide')).toBeEnabled()
      await button(window_, 'Închide').click()
      // The same version sent again is the same document.
      await send(1)
      await send(2)
      expect(mails.map(mail => mail.attachments[0].filename)).toEqual([file(2), file(2)])
      expect((await fixture(page, () => window.fixture.pdfs)).map(pdf => [pdf.numarRaport, pdf.offerNumber])).toEqual([['#002638', 2], ['#002638', 2], ['#002638', 2]])
      if (kind === 'deviz') {
        expect(mails[1].subject).toBe('Deviz pentru tichetul #002638')
        expect((await fixture(page, () => window.fixture.work.devizDocument)).numarDeviz).toBe('#002638-DEV2')
      }

      window_ = await open(page, kind)
      if (kind === 'offer') await button(window_, 'Începe versiune nouă').click()
      await window_.getByLabel('Discount (%)').fill('5')
      download = page.waitForEvent('download')
      await button(window_, 'Descarcă PDF').click()
      expect((await download).suggestedFilename()).toBe(file(3).replace('.pdf', ' previzualizare.pdf'))
      await expect(button(window_, 'Salvează')).toBeEnabled()
      await button(window_, 'Salvează').click()
      await expect(window_.getByText(new RegExp(`^${label(3)} · `))).toHaveCount(1)
      download = page.waitForEvent('download')
      await button(window_, 'Descarcă PDF').click()
      expect((await download).suggestedFilename()).toBe(file(3))
      await done(page)
    }
  },

  'cât se salvează, fereastra nu se închide și nimic nu se apasă': async () => {
    for (const kind of KINDS) {
      const page = await ticket()
      const window_ = await open(page, kind)
      await window_.getByPlaceholder('Denumire produs sau serviciu').first().fill('Modificat')
      await page.evaluate(() => { window.fixture.delay = 400 })
      await window_.getByRole('button', { name: 'Salvează', exact: true }).click()
      await expect(window_.getByRole('button', { name: 'Se salvează...' })).toBeVisible()
      await window_.getByRole('button', { name: 'Close' }).click()
      await window_.getByPlaceholder('Denumire produs sau serviciu').first().press('Escape', { timeout: 1000 }).catch(() => {})
      for (const name of ['Descarcă PDF', SEND[kind], 'Închide']) await expect(window_.getByRole('button', { name, exact: true })).toBeDisabled()
      await expect(window_.getByRole('button', { name: 'Salvează', exact: true })).toBeEnabled()
      await expect(window_).toBeVisible()
      await window_.getByRole('button', { name: 'Închide', exact: true }).click()
      await expect(window_).toHaveCount(0)
      await done(page)
    }
  },

  'devizul nou: rândurile calculate urmează prețurile din Setări până la prima modificare': async () => {
    const page = await ticket({ work: { products: [], devizProducts: null, devizVersions: [] }, changes: { settings: {} } })
    const window_ = await open(page, 'deviz')
    const total = window_.getByText('Subtotal:')
    await expect(total).toHaveText('Subtotal: 1072.00 lei')
    const prices = values => page.evaluate(values => { window.fixture.settings = values; dispatchEvent(new Event('settings')) }, values)
    await prices({ 'deviz.baseVisitPrice': 356, 'deviz.laborHourlyPrice': 240 })
    await expect(total).toHaveText('Subtotal: 1316.00 lei')
    await expect(window_.getByText('150 min total')).toBeVisible()
    await expect(window_.getByRole('button', { name: SEND.deviz })).toBeDisabled()
    await window_.getByPlaceholder('Denumire produs sau serviciu').first().fill('Deplasare')
    await prices({ 'deviz.baseVisitPrice': 1, 'deviz.laborHourlyPrice': 1 })
    await expect(total).toHaveText('Subtotal: 1316.00 lei')
    await window_.getByRole('button', { name: 'Salvează', exact: true }).click()
    await expect(window_.getByText('150 min total')).toHaveCount(0)
    await expect(window_.getByRole('button', { name: SEND.deviz })).toBeEnabled()
    await done(page)
  },

  'tichet nepreluat: același mesaj, în același loc': async () => {
    const places = []
    for (const kind of KINDS) {
      const page = await ticket({ work: { preluatDispecer: false }, changes: { role: 'contabil' } })
      const window_ = await open(page, kind)
      const note = window_.getByText('Editorul este disponibil după preluarea tichetului de către dispecer.')
      await expect(window_.getByText('Disponibil după preluare', { exact: true })).toBeVisible()
      places.push(await note.boundingBox())
      for (const name of ['Salvează', SEND[kind]]) await expect(window_.getByRole('button', { name, exact: true })).toBeDisabled()
      await expect(window_.getByPlaceholder('Denumire produs sau serviciu').first()).toBeDisabled()
      await done(page)
    }
    expect(places[0]).toEqual(places[1])
  },

  'telefon: fereastră întreagă, cu butoanele vizibile': async () => {
    for (const sent of [false, true]) {
      const places = []
      for (const kind of KINDS) {
        const page = await ticket({ viewport: PHONE, work: sent ? { statusOferta: 'OFERTAT' } : {} })
        const window_ = await open(page, kind)
        await page.screenshot({ path: path.join(SHOTS, `${kind}-telefon${sent ? '-trimis' : ''}.png`) })
        expect(await page.evaluate(() => [...document.querySelectorAll('.fixed.inset-0')].length), 'pe telefon rămâne modală').toBe(1)
        expect(await badButtons(window_), kind).toEqual([])
        expect(await window_.evaluate(element => element.scrollWidth <= element.clientWidth && document.documentElement.scrollWidth <= innerWidth), `${kind}: se derulează lateral`).toBe(true)
        await window_.getByRole('button', { name: 'Restaurează' }).last().scrollIntoViewIfNeeded()
        await expect(window_.getByRole('button', { name: 'Restaurează' }).last()).toBeInViewport()
        const { salvare, descarcare, trimitere, inchidere, X, titlul } = await layout(window_)
        places.push({ salvare, descarcare, trimitere, inchidere, X, titlul })
        await done(page)
      }
      expect(places[0]).toEqual(places[1])
    }
  },
}

async function done(page) {
  const problems = page.problems
  await page.close()
  expect(problems, 'erori în pagină').toEqual([])
}

const queue = Object.entries(scenarios).filter(([name]) => name.includes(process.argv[2] || ''))
const failed = []
const run = async () => {
  for (let next; (next = queue.shift());) {
    const [name, check] = next
    try {
      await check()
      console.log(`PASS ${name}`)
    } catch (error) {
      failed.push(name)
      console.error(`FAIL ${name}\n${String(error.message).split('\n').slice(0, 24).join('\n')}`)
    }
  }
}
// Two at a time: the whole file takes under a minute.
await Promise.all([run(), run()])
if (!failed.length) console.log('Toate scenariile au trecut.')
// Leaving the process stops Chrome at once; asked to quit, it sometimes takes minutes.
process.exit(failed.length ? 1 : 0)
