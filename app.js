const units = ['TL', 'USD', 'EUR', 'Gram altın', 'Çeyrek altın', 'Yarım altın', 'Tam altın',
  'Cumhuriyet altını', '22 ayar bilezik (gram)'];
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = value => value.toLocaleString('tr-TR', { maximumFractionDigits: 8 });
const tl = value => Number.isFinite(value) ? value.toLocaleString('tr-TR', {
  style: 'currency', currency: 'TRY'
}) : '—';
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const options = () => units.map(unit => `<option>${unit}</option>`).join('');
const positive = n => Number.isFinite(n) && n > 0;
const epsilon = 1e-8;
const remaining = debt => {
  const amount = debt.amount - debt.payments.reduce((sum, payment) => sum + payment.deduct, 0);
  return amount <= epsilon ? 0 : amount;
};
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const empty = () => ({ debts: [], rates: { TL: 1 } });
let session;
let page = 'home';
let market;
let priceStatus = 'Fiyat bekleniyor';
let refreshing = false;
let saving = false;
let idleTimer;
let idleDeadline;

function validate(data) {
  if (!Array.isArray(data?.debts) || !data.rates || typeof data.rates !== 'object' ||
      !data.debts.every(debt => typeof debt?.id === 'string' && typeof debt.person === 'string' &&
        units.includes(debt.unit) && positive(debt.amount) && positive(debt.initial) &&
        Array.isArray(debt.payments) && debt.payments.every(payment =>
          units.includes(payment?.unit) && positive(payment.amount) && positive(payment.deduct)))) {
    throw new Error('Kayıt biçimi geçersiz.');
  }
  data.rates = Object.fromEntries(units.filter(unit => positive(data.rates[unit]))
    .map(unit => [unit, data.rates[unit]]));
  data.rates.TL = 1;
  return data;
}

function loginView(message = '') {
  const exists = localStorage.getItem(vault.vaultKey) !== null;
  $('login').hidden = false;
  $('account').hidden = true;
  $('lock').hidden = true;
  $('main').replaceChildren();
  for (const id of ['total', 'breakdown', 'status', 'message']) $(id).textContent = '';
  const form = $('loginForm');
  form.reset();
  form.elements.password.autocomplete = exists ? 'current-password' : 'new-password';
  $('confirmLabel').hidden = exists;
  form.elements.confirmation.required = !exists;
  $('loginTitle').textContent = exists ? 'Kasanın kilidini aç' : 'Kasa parolası oluştur';
  $('loginButton').textContent = exists ? 'Giriş yap' : 'Kasa oluştur';
  $('loginStatus').textContent = message || (exists ? '' :
    'En az 12 karakter kullanın. Bu tarayıcıdaki eski kayıtlar kasaya aktarılır.');
}

function lock(message) {
  session = undefined;
  clearTimeout(idleTimer);
  loginView(message);
}

function resetIdle() {
  if (!session) return;
  clearTimeout(idleTimer);
  const delay = 5 * 60 * 1000;
  idleDeadline = Date.now() + delay;
  idleTimer = setTimeout(() => lock(), delay);
}

$('loginForm').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  $('loginButton').disabled = true;
  $('loginStatus').textContent = '';
  try {
    const password = form.elements.password.value;
    let previous = localStorage.getItem(vault.vaultKey);
    let opened;
    if (previous !== null) {
      opened = await vault.decrypt(JSON.parse(previous), password);
      validate(opened.data);
    } else {
      if (password.length < 12 || password !== form.elements.confirmation.value) {
        $('loginStatus').textContent = 'En az 12 karakter girin ve aynı parolayı doğrulayın.';
        return;
      }
      const legacy = localStorage.getItem(vault.legacyKey);
      const data = validate(legacy === null ? empty() : JSON.parse(legacy));
      const salt = vault.random(16);
      const key = await vault.derive(password, salt, 2);
      const encrypted = await vault.encrypt(data, key, salt);
      validate((await vault.decrypt(encrypted, password)).data);
      previous = await vault.write(null, encrypted, legacy);
      opened = { data, salt, key };
    }
    form.reset();
    session = { ...opened, previous };
    $('account').hidden = false;
    $('login').hidden = true;
    resetIdle();
    $('lock').hidden = false;
    show('home');
    window.scrollTo(0, 0);
    refreshRates();
  } catch (error) {
    $('loginStatus').textContent = error.name === 'OperationError'
      ? 'Parola hatalı veya şifreli kayıt hasarlı.' : 'Kasa açılamadı. ' + error.message;
  } finally {
    $('loginButton').disabled = false;
  }
};

async function save(change, destination = page, message = 'Kaydedildi.') {
  if (saving || !session) return;
  const current = session;
  saving = true;
  try {
    const data = JSON.parse(JSON.stringify(current.data));
    change(data);
    const encrypted = await vault.encrypt(data, current.key, current.salt);
    if (session !== current) return;
    current.previous = await vault.write(current.previous, encrypted);
    current.data = data;
    if (session === current) {
      show(destination);
      $('message').textContent = message;
    }
  } catch (error) {
    if (session === current) $('message').textContent = 'Kaydedilemedi. ' + error.message;
  } finally {
    saving = false;
  }
}

function rates() {
  const data = session.data;
  if (data.manualDate) return data.rates;
  return market?.rates || data.rates;
}

function totals() {
  const current = rates();
  const quantities = new Map();
  for (const debt of session.data.debts) {
    const left = remaining(debt);
    if (left) quantities.set(debt.unit, (quantities.get(debt.unit) || 0) + left);
  }
  const distribution = [
    { label: 'Dolar', color: 'usd', units: ['USD'] },
    { label: 'Euro', color: 'eur', units: ['EUR'] },
    { label: 'Türk lirası', color: 'try', units: ['TL'] },
    { label: 'Altın', color: 'gold', units: units.slice(3) }
  ].map(group => {
    const balances = group.units.filter(unit => quantities.has(unit));
    const value = balances.reduce((sum, unit) => sum + quantities.get(unit) * current[unit], 0);
    return { ...group, balances, value };
  }).filter(group => group.balances.length);
  const total = distribution.reduce((sum, group) => sum + group.value, 0);
  const complete = Number.isFinite(total);
  $('total').textContent = complete ? tl(total) : 'Fiyat eksik';
  renderDistribution(distribution, quantities, complete ? total : 0);
  const { manualDate, updated } = session.data;
  $('status').textContent = manualDate ? `Elle girilen fiyatlar · ${manualDate}` :
    market ? `${market.source} · ${market.asOf} (Türkiye saati) · ${priceStatus}` :
      [updated && 'Kayıtlı eski fiyat: ' + updated, priceStatus].filter(Boolean).join(' · ');
  if ($('ratesStatus')) $('ratesStatus').textContent = $('status').textContent;
}

function renderDistribution(groups, quantities, total) {
  const breakdown = $('breakdown');
  const percentages = new Intl.NumberFormat('tr-TR', {
    style: 'percent', maximumFractionDigits: 1
  });
  breakdown.hidden = !groups.length;
  breakdown.innerHTML = groups.length ? `
    <h2>Birimlere göre dağılım</h2>
    ${total > 0 ? '<div class="debt-chart" aria-hidden="true"></div>' :
      '<p class="muted">Tüm fiyatlar hazır olduğunda yüzdeler gösterilir.</p>'}
    <ul>${groups.map(group => {
      const share = total > 0 ? group.value / total : 0;
      const percent = share > 0 && share < 0.001 ? '%0,1’den az' : percentages.format(share);
      const unitsText = group.balances.map(unit => fmt(quantities.get(unit)) + ' ' + unit).join(' · ');
      return `<li>
        <span class="debt-swatch share-${group.color}" aria-hidden="true"></span>
        <span>${group.label}</span>
        <strong>${Number.isFinite(group.value) ? tl(group.value) : 'Fiyat eksik'}</strong>
        ${total > 0 ? `<small>${percent}</small>` : ''}
        <small class="debt-quantities">${unitsText}</small>
      </li>`;
    }).join('')}</ul>` : '';
  if (total <= 0) return;
  const bar = breakdown.querySelector('.debt-chart');
  for (const group of groups) {
    const share = group.value / total;
    const segment = document.createElement('span');
    segment.className = 'share-' + group.color;
    segment.style.flexGrow = share;
    if (share >= 0.15) segment.textContent = percentages.format(share);
    bar.append(segment);
  }
}

function show(destination) {
  if (!session) return;
  page = destination;
  $('message').textContent = '';
  $('overview').hidden = page !== 'home';
  $('main').hidden = page === 'home';
  for (const button of document.querySelectorAll('[data-page]')) {
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  totals();
  if (page === 'home') {
    $('main').replaceChildren();
    return;
  }
  if (page === 'backup') return showBackup();
  if (page === 'add') return debtForm();
  if (page === 'rates') return showRates();
  const debts = session.data.debts.filter(debt => page === 'archive' ? !remaining(debt) : remaining(debt));
  const current = rates();
  $('main').innerHTML = debts.length ? '' : '<section>Henüz kayıt yok.</section>';
  for (const person of new Set(debts.map(debt => debt.person))) {
    const group = debts.filter(debt => debt.person === person);
    const section = document.createElement('section');
    const total = group.reduce((sum, debt) => sum + (remaining(debt) ? remaining(debt) * current[debt.unit] : 0), 0);
    section.innerHTML = `<h2>${esc(person)}</h2><strong>${tl(total)}</strong>`;
    for (const debt of group) {
      const left = remaining(debt);
      const value = left ? left * current[debt.unit] : 0;
      const article = document.createElement('article');
      article.innerHTML = `<b>${fmt(left)} ${esc(debt.unit)}</b>
        <p class="muted">${esc(debt.date)} · İlk miktar: ${fmt(debt.amount)} · ${esc(debt.note)}</p>
        <p>İlk değer: ${tl(positive(debt.originalTL) ? debt.originalTL : debt.amount * debt.initial)}</p>
        <p>Güncel kalan değer: ${tl(value)}</p>
        <p>Kalan borçtaki fiyat farkı: ${tl(value - left * debt.initial)}</p>
        <div class="debt-actions">
          ${left ? '<button type="button" data-action="pay">Ödeme ekle</button>' : ''}
          <button type="button" data-action="edit">Düzenle</button>
          <button type="button" data-action="delete" class="danger">Sil</button>
        </div>
        <details><summary>Ödeme geçmişi</summary>
        ${debt.payments.map(payment => `<p>${esc(payment.date)}: ${fmt(payment.amount)} ${esc(payment.unit)}
          → ${fmt(payment.deduct)} ${esc(debt.unit)}
          <br><small>İşlem fiyatları: ${tl(payment.fromRate)} / ${tl(payment.toRate)}</small></p>`).join('') || 'Ödeme yok'}
        </details>`;
      const paymentButton = article.querySelector('[data-action="pay"]');
      if (paymentButton) paymentButton.onclick = () => pay(debt);
      article.querySelector('[data-action="edit"]').onclick = () => debtForm(debt);
      article.querySelector('[data-action="delete"]').onclick = () => {
        const index = session.data.debts.indexOf(debt);
        if (index < 0 || !confirm(`${debt.person} · ${fmt(debt.amount)} ${debt.unit} borcu ve varsa ödeme geçmişi kalıcı olarak silinsin mi?`)) return;
        save(data => data.debts.splice(index, 1), page, 'Borç silindi.');
      };
      section.append(article);
    }
    $('main').append(section);
  }
}

const numberInput = (name, required = true) =>
  `<input name="${name}" inputmode="decimal" type="number" min="0.000001" step="any" ${required ? 'required' : ''}>`;
const dateInput = () => `<input name="date" type="date" value="${today()}" max="${today()}" required>`;

function datedRate(unit, date) {
  if (unit === 'TL') return 1;
  if (date === today()) return rates()[unit];
  return market?.history[date]?.[unit];
}

function bindPrices(form, fields, sameUnit = () => false, quote = datedRate) {
  function update() {
    for (const [name, getUnit] of fields) {
      const input = form.elements[name];
      const unit = getUnit();
      input.value = quote(unit, form.elements.date.value) || '';
      input.readOnly = unit === 'TL';
      input.required = !sameUnit();
    }
    form.querySelector('.quoteHint').textContent = sameUnit() ?
      'Aynı birimde ödeme doğrudan kalan miktardan düşer.' :
      'Geçmiş fiyat arşivde varsa otomatik dolar. Boş fiyatı elle girebilirsiniz.';
  }
  form.elements.date.addEventListener('change', update);
  form.elements.unit.addEventListener('change', update);
  update();
}

function debtForm(debt) {
  const index = debt ? session.data.debts.indexOf(debt) : -1;
  const hasPayments = Boolean(debt?.payments.length);
  $('message').textContent = '';
  $('main').innerHTML = `<section><h2>${debt ? 'Borcu düzenle' : 'Yeni borç'}</h2><form id="addform">
    <label>Kişi adı<input name="person" required list="people"></label>
    <datalist id="people">${[...new Set(session.data.debts.map(debt => debt.person))]
      .map(name => `<option value="${esc(name)}"></option>`).join('')}</datalist>
    <label>Para birimi<select name="unit" ${hasPayments ? 'disabled' : ''}>${options()}</select></label>
    ${hasPayments ? '<p class="muted">Ödeme kaydı bulunan borcun birimi sabittir.</p>' : ''}
    <label id="tlConversion"><input id="convertFromTL" type="checkbox"> TL tutarından hesapla</label>
    <label id="unitAmount">Miktar${numberInput('amount')}</label>
    <label id="originalAmount" hidden>İlk borç tutarı (TL)${numberInput('originalTL', false)}</label>
    <label>Borç tarihi${dateInput()}</label>
    <label>O tarihte birim satış fiyatı (TL)${numberInput('initial')}</label>
    <p class="muted quoteHint"></p>
    <p class="muted" id="convertedAmount" role="status" hidden></p>
    <label>Not<input name="note"></label>
    <div class="debt-actions">
      <button>Kaydet</button><button type="button" id="cancelDebt">Vazgeç</button>
    </div></form></section>`;
  const form = $('addform');
  if (debt) {
    for (const field of ['person', 'unit', 'amount', 'date', 'note']) {
      form.elements[field].value = debt[field] ?? '';
    }
  }
  bindPrices(form, [['initial', () => form.elements.unit.value]], undefined,
    (unit, date) => debt && unit === debt.unit && date === debt.date ? debt.initial : datedRate(unit, date));
  const convert = $('convertFromTL');
  const { unit: unitInput, amount: amountInput, originalTL: originalInput, initial: rateInput } = form.elements;
  const isConversion = () => unitInput.value !== 'TL' && convert.checked;
  convert.checked = positive(debt?.originalTL);
  if (convert.checked) originalInput.value = debt.originalTL;

  function updateConversion() {
    const converting = isConversion();
    $('tlConversion').hidden = unitInput.value === 'TL';
    $('unitAmount').hidden = amountInput.disabled = converting;
    $('originalAmount').hidden = originalInput.disabled = !converting;
    originalInput.required = converting;
    const converted = Number(originalInput.value) / Number(rateInput.value);
    $('convertedAmount').hidden = !converting;
    $('convertedAmount').textContent = positive(converted)
      ? `Hesaplanan borç: ${fmt(converted)} ${unitInput.value}` : 'TL tutarını ve dönüşüm kurunu girin.';
  }

  form.addEventListener('change', updateConversion);
  form.addEventListener('input', updateConversion);
  updateConversion();
  $('cancelDebt').onclick = () => show(page === 'add' ? 'debts' : page);
  form.onsubmit = event => {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const person = f.person.trim();
    const unit = hasPayments ? debt.unit : f.unit;
    const initial = unit === 'TL' ? 1 : Number(f.initial);
    const originalTL = isConversion() ? Number(f.originalTL) : undefined;
    const amount = isConversion() ? originalTL / initial : Number(f.amount);
    if (!person || !validDate(f.date) || !positive(amount) || !positive(initial) || !positive(amount * initial)) {
      $('message').textContent = 'Kişi adını, tarihi, miktarı ve fiyatı kontrol edin.';
      return;
    }
    if (hasPayments) {
      const paid = debt.payments.reduce((sum, payment) => sum + payment.deduct, 0);
      if (amount < paid - epsilon) {
        $('message').textContent = `Borç miktarı ödenen ${fmt(paid)} ${unit} tutarından az olamaz.`;
        return;
      }
      if (debt.payments.some(payment => validDate(payment.date) && payment.date < f.date)) {
        $('message').textContent = 'Borç tarihi, ilk ödeme tarihinden sonra olamaz.';
        return;
      }
    }
    const updated = { ...debt, ...f, person, unit, amount, initial, originalTL,
      id: debt?.id ?? crypto.randomUUID(), payments: debt?.payments ?? [] };
    save(data => {
      if (debt) data.debts[index] = updated;
      else data.debts.push(updated);
    }, remaining(updated) ? 'debts' : 'archive', debt ? 'Borç güncellendi.' : 'Kaydedildi.');
  };
}

function pay(debt) {
  $('main').innerHTML = `<section><h2>Ödeme · ${esc(debt.person)}</h2>
    <p>Kalan: ${fmt(remaining(debt))} ${esc(debt.unit)}</p><form id="payform">
    <label>Tarih${dateInput()}</label><label>Ödeme birimi<select name="unit">${options()}</select></label>
    <label>Miktar${numberInput('amount')}</label>
    <label>Ödeme biriminin işlem günü satış fiyatı (TL)${numberInput('fromRate')}</label>
    <label>Borç biriminin işlem günü satış fiyatı (TL)${numberInput('toRate')}</label>
    <p class="muted quoteHint"></p><button>Ödemeyi kaydet</button></form></section>`;
  const form = $('payform');
  form.elements.unit.value = debt.unit;
  const sameUnit = () => form.elements.unit.value === debt.unit;
  bindPrices(form, [['fromRate', () => form.elements.unit.value], ['toRate', () => debt.unit]], sameUnit);
  form.onsubmit = event => {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const amount = Number(f.amount);
    const fromRate = f.unit === 'TL' ? 1 : Number(f.fromRate) || null;
    const toRate = debt.unit === 'TL' ? 1 : Number(f.toRate) || null;
    const deduct = sameUnit() ? amount : amount * fromRate / toRate;
    const left = remaining(debt);
    if (!validDate(f.date) || (validDate(debt.date) && f.date < debt.date) || !positive(deduct) ||
        (!sameUnit() && (!positive(fromRate) || !positive(toRate)))) {
      $('message').textContent = 'Ödeme tarihini, miktarı ve işlem fiyatlarını kontrol edin.';
      return;
    }
    if (deduct > left + epsilon) {
      $('message').textContent = 'Ödeme kalan borcu aşıyor.';
      return;
    }
    save(data => {
      const record = data.debts[session.data.debts.indexOf(debt)];
      record.payments.push({ ...f, amount, fromRate, toRate, deduct: Math.min(deduct, left) });
    }, deduct >= left - epsilon ? 'archive' : 'debts');
  };
}

function showRates() {
  const current = rates();
  $('main').innerHTML = `<section><h2>Satış fiyatları</h2>
    <p id="ratesStatus" class="muted" role="status"></p>
    <button id="refresh">Otomatik fiyatları yenile</button>
    <p><a href="https://api.gramhane.com/" target="_blank" rel="noopener noreferrer">Kaynak: Gramhane</a> ·
    <a href="https://gramhane.com/arsiv" target="_blank" rel="noopener noreferrer">Geçmiş fiyat arşivi</a></p>
    <form id="rateform">${units.slice(1).map(unit => `<label>${unit} (TL)${numberInput(unit, false)}</label>`).join('')}
    <button>Elle girilen fiyatları kaydet</button></form></section>`;
  $('ratesStatus').textContent = $('status').textContent;
  const form = $('rateform');
  for (const unit of units.slice(1)) form.elements[unit].value = current[unit] || '';
  form.onsubmit = event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    save(data => {
      data.rates = { TL: 1 };
      for (const [unit, value] of Object.entries(values)) {
        if (positive(Number(value))) data.rates[unit] = Number(value);
      }
      data.manualDate = today();
    });
  };
  $('refresh').onclick = async () => {
    const currentSession = session;
    if (await refreshRates() && session === currentSession && page === 'rates') {
      if (session?.data.manualDate) await save(data => { delete data.manualDate; }, 'rates', 'Otomatik fiyatlar etkin.');
      else if (session) show('rates');
    }
  };
}

function showBackup() {
  $('main').innerHTML = `<section><h2>Şifreli yedekleme</h2>
    <p class="muted">İndirilen dosyayı açmak için yedeği aldığınız andaki kasa parolası gerekir.</p>
    <button id="backup">Şifreli yedek indir</button>
    <form id="restoreForm">
      <label>Yedek dosyası<input type="file" name="file" accept=".json,application/json" required></label>
      <label>Yedek parolası<input type="password" name="password" autocomplete="off" required></label>
      <button>Yedekteki kayıtları ekle</button>
    </form></section>`;
  $('backup').onclick = backup;
  $('restoreForm').onsubmit = restore;
}

function backup() {
  const url = URL.createObjectURL(new Blob([session.previous], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'borclarim-sifreli.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function restore(event) {
  event.preventDefault();
  const current = session;
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const file = form.elements.file.files[0];
    const password = form.elements.password.value;
    form.elements.password.value = '';
    const restored = validate((await vault.decrypt(JSON.parse(await file.text()), password)).data);
    if (session !== current) return;
    await save(data => {
      for (const unit of units) {
        if (!data.rates[unit] && restored.rates[unit]) data.rates[unit] = restored.rates[unit];
      }
      for (const debt of restored.debts) {
        const index = data.debts.findIndex(record => record.id === debt.id);
        if (index === -1) {
          data.debts.push(debt);
          continue;
        }
        const existing = data.debts[index];
        const sameDebt = ['person', 'unit', 'amount', 'initial', 'date', 'note']
          .every(field => existing[field] === debt[field]);
        const sharedPayments = Math.min(existing.payments.length, debt.payments.length);
        const sameHistory = existing.payments.slice(0, sharedPayments)
          .every((payment, i) => JSON.stringify(payment) === JSON.stringify(debt.payments[i]));
        if (!sameDebt || !sameHistory) {
          throw new Error('Yedekte aynı borca ait farklı bir kayıt var. Mevcut kayıtlar korundu.');
        }
        if (debt.payments.length > existing.payments.length) data.debts[index] = debt;
      }
    }, 'backup', 'Yedek işlendi. Mevcut kayıtlar korundu.');
  } catch {
    if (session === current) $('message').textContent = 'Yedek açılamadı. Parolayı ve dosyayı kontrol edin.';
  } finally {
    button.disabled = false;
  }
}

function validRates(value) {
  return value?.TL === 1 && units.every(unit => positive(value[unit]));
}

async function refreshRates() {
  if (refreshing) return false;
  refreshing = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch('./fiyatlar.json', { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const value = await response.json();
    if (!validRates(value.rates) || !validDate(value.asOf?.slice(0, 10)) ||
        value.source !== 'Gramhane' || !value.history ||
        !Object.entries(value.history).every(([date, rates]) => validDate(date) && validRates(rates))) {
      throw new Error('Geçersiz fiyat dosyası');
    }
    market = value;
    try { localStorage.setItem('borclarim-public-prices', JSON.stringify(market)); } catch {}
    const age = Date.now() - Date.parse(value.asOf.replace(' ', 'T') + '+03:00');
    priceStatus = age > 36 * 3600000 ? 'Son fiyat 36 saatten eski' : 'Son yayımlanan satış fiyatları';
    return true;
  } catch {
    priceStatus = 'Fiyatlar yenilenemedi. Varsa son kayıtlı fiyatlar gösteriliyor.';
    return false;
  } finally {
    clearTimeout(timeout);
    refreshing = false;
    if (session) {
      totals();
      if (!$('main').querySelector('form')) show(page);
    }
  }
}

try {
  const cached = JSON.parse(localStorage.getItem('borclarim-public-prices'));
  if (cached && validRates(cached.rates) && cached.history) market = cached;
} catch {}
for (const button of document.querySelectorAll('[data-page]')) {
  button.onclick = () => {
    show(button.dataset.page);
    window.scrollTo(0, 0);
  };
}
$('lock').onclick = () => lock();
document.addEventListener('pointerdown', resetIdle);
document.addEventListener('keydown', resetIdle);
document.addEventListener('visibilitychange', () => {
  if (!session || document.hidden) return;
  if (Date.now() >= idleDeadline) lock();
  else refreshRates();
});
window.addEventListener('pagehide', () => { if (session) lock(); });
window.addEventListener('storage', event => {
  if (session && (event.key === vault.vaultKey || event.key === null)) {
    lock('Kayıt başka bir sekmede değişti. Kasayı yeniden açın.');
  }
});
loginView();
setInterval(() => { if (session && !document.hidden) refreshRates(); }, 5 * 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
