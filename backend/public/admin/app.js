const API_BASE = '/api';
let token = localStorage.getItem('dairy_admin_token') || '';
let activeTab = 'overview';

const inr = (paise) => `₹${(Number(paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  if (res.status === 401 || res.status === 403) {
    if (path !== '/auth/admin-login') {
      logout();
    }
  }
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('text/csv')) {
    return res.text();
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showModal(html) {
  const backdrop = document.getElementById('modalBackdrop');
  const box = document.getElementById('modalBox');
  box.innerHTML = html;
  backdrop.classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.add('hidden');
}

document.getElementById('modalBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modalBackdrop') closeModal();
});

function logout() {
  token = '';
  localStorage.removeItem('dairy_admin_token');
  document.getElementById('appView').classList.add('hidden');
  document.getElementById('loginView').classList.remove('hidden');
}

document.getElementById('logoutBtn').addEventListener('click', logout);
document.getElementById('refreshBtn').addEventListener('click', () => loadTab(activeTab));

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const identifier = document.getElementById('loginIdentifier').value.trim();
  const password = document.getElementById('loginPassword').value.trim();
  const errEl = document.getElementById('loginError');
  errEl.classList.add('hidden');

  try {
    const res = await api('/auth/admin-login', {
      method: 'POST',
      body: JSON.stringify({ email: identifier, password }),
    });
    token = res.token;
    localStorage.setItem('dairy_admin_token', token);
    enterApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset.tab;
    loadTab(activeTab);
  });
});

function enterApp() {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appView').classList.remove('hidden');
  loadTab(activeTab);
}

async function updateStatusHeader() {
  try {
    const h = await api('/health');
    document.getElementById('istClock').textContent = `IST Time: ${h.ist.dateStr} ${h.ist.timeStr} IST`;
    const cBadge = document.getElementById('cutoffBadge');
    cBadge.textContent = h.cutoff.isTomorrowLocked
      ? `Cutoff ${h.cutoff.cutoffTime} IST: TOMORROW LOCKED`
      : `Cutoff ${h.cutoff.cutoffTime} IST: ${h.cutoff.minutesUntilCutoff}m left`;
    cBadge.className = `pill ${h.cutoff.isTomorrowLocked ? 'pill-warn' : 'pill-green'}`;

    const lBadge = document.getElementById('lockoutBadge');
    lBadge.textContent = h.lockout.isLockedOut
      ? `Rider Lockout ${h.lockout.lockoutTime} IST: ACTIVE`
      : `Rider Window Open (Lockout ${h.lockout.lockoutTime} IST)`;
    lBadge.className = `pill ${h.lockout.isLockedOut ? 'pill-red' : 'pill-green'}`;
  } catch (_) {}
}

async function loadTab(tab) {
  await updateStatusHeader();
  const root = document.getElementById('tabContent');
  root.innerHTML = '<div class="card">Loading...</div>';

  const titles = {
    overview: "Today's Delivery Status & Reports",
    demand: "Tomorrow's Procurement & Packing Sheet",
    products: 'Product Catalogue Management',
    customers: 'Customers, Subscriptions & Wallets',
    riders: 'Riders & Route Assignment',
    offers: 'Offers & Gamification Analytics',
    complaints: 'Customer Complaints & Refunds',
    settings: 'Operational Settings (IST)',
  };
  document.getElementById('pageTitle').textContent = titles[tab] || 'Admin';

  try {
    if (tab === 'overview') await renderOverview(root);
    else if (tab === 'demand') await renderDemand(root);
    else if (tab === 'products') await renderProducts(root);
    else if (tab === 'customers') await renderCustomers(root);
    else if (tab === 'riders') await renderRiders(root);
    else if (tab === 'offers') await renderOffers(root);
    else if (tab === 'complaints') await renderComplaints(root);
    else if (tab === 'settings') await renderSettings(root);
  } catch (err) {
    root.innerHTML = `<div class="card error-text">Error: ${err.message}</div>`;
  }
}

async function renderOverview(root) {
  const d = await api('/admin/dashboard');
  const t = d.todayTotals;

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card hero">
        <div class="kpi-label">Today's Morning Fulfillment Rate</div>
        <div class="kpi-value">${t.fulfillmentRatePct}%</div>
        <div class="kpi-sub">${t.delivered} of ${t.total} stops delivered before ${d.lockout.lockoutTime} IST</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Delivered / Pending / Missed</div>
        <div class="kpi-value">${t.delivered} / ${t.pending} / ${t.notDelivered}</div>
        <div class="kpi-sub">Updates live as riders mark stops</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Today's Delivered Revenue</div>
        <div class="kpi-value">${inr(t.revenuePaise)}</div>
        <div class="kpi-sub">Prepaid wallet + COD settled</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Tomorrow's Packed Units</div>
        <div class="kpi-value">${d.tomorrowDemand.totalUnits} units</div>
        <div class="kpi-sub">${d.tomorrowDemand.totalStops} stops • ${d.cutoff.isTomorrowLocked ? 'LOCKED' : 'Live'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Open Complaints</div>
        <div class="kpi-value">${d.openComplaintsCount}</div>
        <div class="kpi-sub">Review &amp; refund in Complaints tab</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Live Route Status (${d.cutoff.todayStr})</h3></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Rider</th><th>Phone</th><th>Total Stops</th><th>Delivered</th><th>Pending</th><th>Not Delivered</th><th>Revenue</th></tr>
          </thead>
          <tbody>
            ${d.routeStats
              .map(
                (r) => `<tr>
                  <td><strong>${r.rider_name}</strong></td>
                  <td>${r.rider_phone}</td>
                  <td>${r.total_stops}</td>
                  <td><span class="pill pill-green">${r.delivered_count}</span></td>
                  <td><span class="pill pill-warn">${r.pending_count}</span></td>
                  <td><span class="pill pill-red">${r.not_delivered_count}</span></td>
                  <td>${inr(r.revenue_paise)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>7-Day Daily Revenue &amp; Not-Delivered Rate</h3></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Date</th><th>Total Stops</th><th>Delivered</th><th>Not Delivered</th><th>Not-Delivered Rate</th><th>Revenue</th></tr>
          </thead>
          <tbody>
            ${d.dailyReports
              .map((row) => {
                const rate = row.total_stops > 0 ? ((row.not_delivered_count / row.total_stops) * 100).toFixed(1) : '0.0';
                return `<tr>
                  <td>${row.delivery_date}</td>
                  <td>${row.total_stops}</td>
                  <td>${row.delivered_count}</td>
                  <td>${row.not_delivered_count}</td>
                  <td>${rate}%</td>
                  <td><strong>${inr(row.revenue_paise)}</strong></td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

async function renderDemand(root) {
  const d = await api('/admin/demand');
  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h3>Procurement &amp; Packing Sheet for ${d.date}</h3>
          <p class="muted">${
            d.isLocked
              ? `LOCKED after ${d.cutoff.cutoffTime} IST cutoff — safe for procurement`
              : `LIVE — updates automatically until ${d.cutoff.cutoffTime} IST cutoff`
          }</p>
        </div>
        <div class="row">
          <span class="pill ${d.isLocked ? 'pill-warn' : 'pill-green'}">${d.totalStops} Stops • ${d.totalUnits} Units • ${inr(d.totalValuePaise)}</span>
          <button id="exportCsvBtn" class="btn btn-primary">⬇ Export CSV</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Product</th><th>Unit</th><th>Subscription Units</th><th>Add-on Units</th><th>Total to Pack</th><th>Est. Value</th></tr>
          </thead>
          <tbody>
            ${d.products
              .map(
                (p) => `<tr>
                  <td>${p.emoji} <strong>${p.name}</strong></td>
                  <td>${p.unit}</td>
                  <td>${p.subscriptionUnits}</td>
                  <td>${p.addonUnits}</td>
                  <td><strong>${p.totalQuantity}</strong></td>
                  <td>${inr(p.totalValuePaise)}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Dispatch Breakdown by Rider</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Rider</th><th>Stops</th><th>Total Units</th></tr></thead>
          <tbody>
            ${d.byRider.map((r) => `<tr><td>${r.riderName}</td><td>${r.stops}</td><td>${r.units}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('exportCsvBtn').addEventListener('click', async () => {
    const csv = await api(`/admin/demand/csv?date=${d.date}`);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `demand-sheet-${d.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });
}

async function renderProducts(root) {
  const { products } = await api('/products?all=true');
  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3>Products (${products.length})</h3>
        <button id="addProdBtn" class="btn btn-primary">+ Add Product</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Product</th><th>Unit</th><th>Category</th><th>Price</th><th>Glass Bottle</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${products
              .map(
                (p) => `<tr>
                  <td>${p.emoji} <strong>${p.name}</strong></td>
                  <td>${p.unit}</td>
                  <td>${p.category}</td>
                  <td>${inr(p.price_paise)}</td>
                  <td>${p.is_returnable_bottle ? 'Yes' : 'No'}</td>
                  <td><span class="pill ${p.is_active ? 'pill-green' : 'pill-red'}">${p.is_active ? 'Active' : 'Inactive'}</span></td>
                  <td class="row">
                    <button class="btn btn-outline btn-sm edit-prod" data-id="${p.id}">Edit</button>
                    <button class="btn btn-outline btn-sm toggle-prod" data-id="${p.id}" data-active="${p.is_active}">${p.is_active ? 'Disable' : 'Enable'}</button>
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('addProdBtn').addEventListener('click', () => openProductModal(null));
  root.querySelectorAll('.edit-prod').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = products.find((x) => x.id === btn.dataset.id);
      openProductModal(p);
    });
  });
  root.querySelectorAll('.toggle-prod').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/admin/products/${btn.dataset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: btn.dataset.active !== '1' }),
      });
      loadTab('products');
    });
  });
}

function openProductModal(product) {
  const isEdit = Boolean(product);
  showModal(`
    <h3>${isEdit ? 'Edit Product' : 'Add Product'}</h3>
    <form id="prodForm" class="stack">
      <label>Name <input id="pName" value="${product?.name || ''}" required /></label>
      <label>Unit <input id="pUnit" value="${product?.unit || '500 ml'}" required /></label>
      <label>Category
        <select id="pCat">
          ${['MILK', 'CURD', 'PANEER', 'GHEE', 'BUTTER', 'OTHER']
            .map((c) => `<option value="${c}" ${product?.category === c ? 'selected' : ''}>${c}</option>`)
            .join('')}
        </select>
      </label>
      <label>Price (₹) <input id="pPrice" type="number" step="0.01" value="${product ? product.price_paise / 100 : 60}" required /></label>
      <label>Emoji <input id="pEmoji" value="${product?.emoji || '🥛'}" /></label>
      <label class="row"><input id="pBottle" type="checkbox" ${product?.is_returnable_bottle ? 'checked' : ''} style="width:auto" /> Returnable Glass Bottle</label>
      <div class="row">
        <button type="submit" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Create Product'}</button>
        <button type="button" class="btn btn-outline" onclick="closeModal()">Cancel</button>
      </div>
    </form>
  `);
  document.getElementById('prodForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById('pName').value.trim(),
      unit: document.getElementById('pUnit').value.trim(),
      category: document.getElementById('pCat').value,
      pricePaise: Math.round(Number(document.getElementById('pPrice').value) * 100),
      emoji: document.getElementById('pEmoji').value.trim() || '🥛',
      isReturnableBottle: document.getElementById('pBottle').checked,
    };
    if (isEdit) {
      await api(`/admin/products/${product.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
    } else {
      await api('/admin/products', { method: 'POST', body: JSON.stringify(payload) });
    }
    closeModal();
    loadTab('products');
  });
}

async function renderCustomers(root) {
  const { customers } = await api('/admin/customers');
  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3>Customers (${customers.length})</h3>
        <input id="custSearch" placeholder="Search name or phone..." style="min-width:240px" />
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Customer</th><th>Phone &amp; Address</th><th>Subscriptions</th><th>Rider</th><th>Streak</th><th>Wallet</th><th>Action</th></tr></thead>
          <tbody id="custTableBody"></tbody>
        </table>
      </div>
    </div>
  `;

  const renderRows = (list) => {
    document.getElementById('custTableBody').innerHTML = list
      .map(
        (c) => `<tr>
          <td><strong>${c.name}</strong><br><small class="muted">${c.tier} • ${c.bottles_due} bottles due</small></td>
          <td>${c.phone}<br><small class="muted">${c.address || ''}</small></td>
          <td>${
            c.subscriptions.length > 0
              ? c.subscriptions.map((s) => `${s.quantity}x ${s.product_name} (${s.frequency})`).join('<br>')
              : '<span class="muted">No active subscription</span>'
          }</td>
          <td>${c.rider_name || 'Unassigned'}</td>
          <td>🔥 ${c.streak_count}d</td>
          <td><strong>${inr(c.wallet_balance_paise)}</strong></td>
          <td><button class="btn btn-outline btn-sm wallet-adj" data-id="${c.id}">Credit / Debit</button></td>
        </tr>`
      )
      .join('');

    document.querySelectorAll('.wallet-adj').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cust = customers.find((x) => x.id === btn.dataset.id);
        openWalletModal(cust);
      });
    });
  };

  renderRows(customers);
  document.getElementById('custSearch').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    renderRows(customers.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q)));
  });
}

function openWalletModal(cust) {
  showModal(`
    <h3>Manual Wallet Adjustment</h3>
    <p class="muted">${cust.name} • Current Balance: <strong>${inr(cust.wallet_balance_paise)}</strong></p>
    <form id="walletAdjForm" class="stack">
      <label>Action
        <select id="adjType">
          <option value="CREDIT">Credit (+ Add Money)</option>
          <option value="DEBIT">Debit (- Deduct Money)</option>
        </select>
      </label>
      <label>Amount (₹) <input id="adjAmt" type="number" min="1" step="0.01" required /></label>
      <label>Reason (Required) <input id="adjReason" placeholder="e.g. Goodwill credit for delayed delivery" required /></label>
      <div id="adjErr" class="error-text hidden"></div>
      <div class="row">
        <button type="submit" class="btn btn-primary">Apply Adjustment</button>
        <button type="button" class="btn btn-outline" onclick="closeModal()">Cancel</button>
      </div>
    </form>
  `);
  document.getElementById('walletAdjForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/admin/customers/${cust.id}/wallet`, {
        method: 'POST',
        body: JSON.stringify({
          type: document.getElementById('adjType').value,
          amountPaise: Math.round(Number(document.getElementById('adjAmt').value) * 100),
          reason: document.getElementById('adjReason').value.trim(),
        }),
      });
      closeModal();
      loadTab('customers');
    } catch (err) {
      const el = document.getElementById('adjErr');
      el.textContent = err.message;
      el.classList.remove('hidden');
    }
  });
}

async function renderRiders(root) {
  const [{ riders }, { customers }] = await Promise.all([api('/admin/riders'), api('/admin/customers')]);
  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3>Riders (${riders.length})</h3>
        <button id="addRiderBtn" class="btn btn-primary">+ Add Rider</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Rider</th><th>Phone</th><th>Assigned Customers</th><th>Today's Stops (D / P / ND)</th><th>Assign Route</th></tr></thead>
          <tbody>
            ${riders
              .map(
                (r) => `<tr>
                  <td><strong>${r.name}</strong></td>
                  <td>${r.phone}</td>
                  <td>${r.assignedCustomersCount} customers</td>
                  <td>${r.todayStats.total} (${r.todayStats.delivered} / ${r.todayStats.pending} / ${r.todayStats.notDelivered})</td>
                  <td><button class="btn btn-outline btn-sm assign-cust" data-id="${r.id}">Assign Customers</button></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('addRiderBtn').addEventListener('click', () => {
    showModal(`
      <h3>Add New Rider</h3>
      <form id="addRiderForm" class="stack">
        <label>Rider Name <input id="rName" required /></label>
        <label>Phone Number <input id="rPhone" required /></label>
        <div class="row">
          <button type="submit" class="btn btn-primary">Add Rider</button>
          <button type="button" class="btn btn-outline" onclick="closeModal()">Cancel</button>
        </div>
      </form>
    `);
    document.getElementById('addRiderForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api('/admin/riders', {
        method: 'POST',
        body: JSON.stringify({ name: document.getElementById('rName').value, phone: document.getElementById('rPhone').value }),
      });
      closeModal();
      loadTab('riders');
    });
  });

  root.querySelectorAll('.assign-cust').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rider = riders.find((r) => r.id === btn.dataset.id);
      showModal(`
        <h3>Assign Customers to ${rider.name}</h3>
        <form id="assignForm" class="stack">
          <div style="max-height:300px;overflow-y:auto;border:1px solid var(--border);padding:10px;border-radius:8px;">
            ${customers
              .map(
                (c) => `<label class="row" style="font-weight:400;margin-bottom:6px">
                  <input type="checkbox" name="custId" value="${c.id}" ${c.assigned_rider_id === rider.id ? 'checked' : ''} style="width:auto" />
                  <span><strong>${c.name}</strong> (${c.address || c.phone})</span>
                </label>`
              )
              .join('')}
          </div>
          <div class="row">
            <button type="submit" class="btn btn-primary">Save Route Assignment</button>
            <button type="button" class="btn btn-outline" onclick="closeModal()">Cancel</button>
          </div>
        </form>
      `);
      document.getElementById('assignForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const checked = Array.from(document.querySelectorAll('#assignForm input[name="custId"]:checked')).map((el) => el.value);
        await api(`/admin/riders/${rider.id}/assign-customers`, {
          method: 'POST',
          body: JSON.stringify({ customerIds: checked }),
        });
        closeModal();
        loadTab('riders');
      });
    });
  });
}

async function renderOffers(root) {
  const { offers } = await api('/admin/offers');
  root.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3>Offers &amp; Usage Analytics</h3>
        <button id="addOfferBtn" class="btn btn-primary">+ Create Offer</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Offer</th><th>Type</th><th>Eligibility &amp; Window</th><th>Limit/User</th><th>Uses</th><th>Total Discount Given</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${offers
              .map(
                (o) => `<tr>
                  <td><strong>${o.title}</strong><br><small class="muted">${o.description}</small></td>
                  <td>${o.type}</td>
                  <td>${o.eligibility}<br><small class="muted">${o.start_date} to ${o.end_date}</small></td>
                  <td>${o.usage_limit_per_customer}</td>
                  <td>${o.total_uses} (${o.unique_customers} users)</td>
                  <td><strong>${inr(o.total_discount_paise)}</strong></td>
                  <td><span class="pill ${o.is_active ? 'pill-green' : 'pill-red'}">${o.is_active ? 'Active' : 'Off'}</span></td>
                  <td><button class="btn btn-outline btn-sm toggle-offer" data-id="${o.id}" data-active="${o.is_active}">${o.is_active ? 'Switch Off' : 'Activate'}</button></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelectorAll('.toggle-offer').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/admin/offers/${btn.dataset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: btn.dataset.active !== '1' }),
      });
      loadTab('offers');
    });
  });

  document.getElementById('addOfferBtn').addEventListener('click', () => {
    const today = new Date().toISOString().slice(0, 10);
    showModal(`
      <h3>Create Offer</h3>
      <form id="offerForm" class="stack">
        <label>Title <input id="oTitle" placeholder="e.g. ₹150 Bonus on ₹3000 Recharge" required /></label>
        <label>Description <input id="oDesc" required /></label>
        <label>Type
          <select id="oType">
            <option value="RECHARGE_BONUS">RECHARGE_BONUS (value in paise)</option>
            <option value="FIRST_N_DAYS_PRICE">FIRST_N_DAYS_PRICE (value in paise)</option>
            <option value="PERCENT_DISCOUNT">PERCENT_DISCOUNT (value in %)</option>
          </select>
        </label>
        <label>Value (paise for bonus/price, or % for discount) <input id="oVal" type="number" value="10000" required /></label>
        <label>Min Amount (paise) <input id="oMin" type="number" value="100000" /></label>
        <label>First N Days (for FIRST_N_DAYS_PRICE) <input id="oDays" type="number" value="7" /></label>
        <label>Eligibility
          <select id="oElig"><option value="ALL">ALL</option><option value="NEW_SUBSCRIBER">NEW_SUBSCRIBER</option></select>
        </label>
        <label>Start Date <input id="oStart" type="date" value="${today}" required /></label>
        <label>End Date <input id="oEnd" type="date" value="2027-12-31" required /></label>
        <label>Usage Limit per Customer <input id="oLimit" type="number" value="1" min="1" required /></label>
        <div class="row">
          <button type="submit" class="btn btn-primary">Create Offer</button>
          <button type="button" class="btn btn-outline" onclick="closeModal()">Cancel</button>
        </div>
      </form>
    `);
    document.getElementById('offerForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api('/admin/offers', {
        method: 'POST',
        body: JSON.stringify({
          title: document.getElementById('oTitle').value.trim(),
          description: document.getElementById('oDesc').value.trim(),
          type: document.getElementById('oType').value,
          value: Number(document.getElementById('oVal').value),
          minAmountPaise: Number(document.getElementById('oMin').value),
          firstNDays: Number(document.getElementById('oDays').value),
          eligibility: document.getElementById('oElig').value,
          startDate: document.getElementById('oStart').value,
          endDate: document.getElementById('oEnd').value,
          usageLimitPerCustomer: Number(document.getElementById('oLimit').value),
        }),
      });
      closeModal();
      loadTab('offers');
    });
  });
}

async function renderComplaints(root) {
  const { complaints } = await api('/complaints');
  root.innerHTML = `
    <div class="card">
      <div class="card-header"><h3>Complaints Queue (${complaints.length})</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Customer</th><th>Category</th><th>Description</th><th>Status</th><th>Refund</th><th>Action</th></tr></thead>
          <tbody>
            ${complaints
              .map(
                (c) => `<tr>
                  <td><strong>${c.customer_name}</strong><br><small class="muted">${c.customer_phone}</small></td>
                  <td>${c.category}</td>
                  <td>${c.description}${c.photo_url ? `<br><a href="${c.photo_url}" target="_blank">View Photo</a>` : ''}</td>
                  <td><span class="pill ${c.status === 'OPEN' ? 'pill-warn' : 'pill-green'}">${c.status}</span></td>
                  <td>${c.refund_paise > 0 ? inr(c.refund_paise) : '-'}</td>
                  <td>${
                    c.status === 'OPEN'
                      ? `<button class="btn btn-primary btn-sm resolve-btn" data-id="${c.id}">Resolve / Refund</button>`
                      : `<small class="muted">${c.admin_note || 'Resolved'}</small>`
                  }</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
  root.querySelectorAll('.resolve-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      showModal(`
        <h3>Resolve Complaint</h3>
        <form id="resForm" class="stack">
          <label>Refund to Wallet (₹, 0 for no refund) <input id="resRefund" type="number" min="0" value="60" /></label>
          <label>Resolution Note <input id="resNote" value="Refunded to wallet for inconvenience" required /></label>
          <div class="row">
            <button type="submit" class="btn btn-primary">Confirm Resolve</button>
            <button type="button" class="btn btn-outline" onclick="closeModal()">Cancel</button>
          </div>
        </form>
      `);
      document.getElementById('resForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        await api(`/admin/complaints/${btn.dataset.id}/resolve`, {
          method: 'POST',
          body: JSON.stringify({
            refundPaise: Math.round(Number(document.getElementById('resRefund').value) * 100),
            adminNote: document.getElementById('resNote').value.trim(),
          }),
        });
        closeModal();
        loadTab('complaints');
      });
    });
  });
}

async function renderSettings(root) {
  const { settings } = await api('/admin/settings');
  root.innerHTML = `
    <div class="card" style="max-width:540px">
      <div class="card-header"><h3>IST Cutoff &amp; Lockout Configuration</h3></div>
      <form id="settingsForm" class="stack">
        <label>Order Cutoff Time (IST HH:mm, default 20:00)
          <input id="sCutoff" value="${settings.orderCutoffTime}" pattern="\\d{2}:\\d{2}" required />
        </label>
        <label>Rider Lockout Time (IST HH:mm, default 07:00)
          <input id="sLockout" value="${settings.riderLockoutTime}" pattern="\\d{2}:\\d{2}" required />
        </label>
        <label>Offline Sync Grace Window (minutes after lockout)
          <input id="sGrace" type="number" min="0" max="180" value="${settings.offlineSyncGraceMinutes}" required />
        </label>
        <label>Low Balance Warning Threshold (days)
          <input id="sDays" type="number" min="1" max="14" value="${settings.lowBalanceDaysThreshold}" required />
        </label>
        <button type="submit" class="btn btn-primary">Save Settings</button>
        <div id="settingsMsg" class="muted"></div>
      </form>
    </div>
  `;
  document.getElementById('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        orderCutoffTime: document.getElementById('sCutoff').value.trim(),
        riderLockoutTime: document.getElementById('sLockout').value.trim(),
        offlineSyncGraceMinutes: Number(document.getElementById('sGrace').value),
        lowBalanceDaysThreshold: Number(document.getElementById('sDays').value),
      }),
    });
    document.getElementById('settingsMsg').textContent = 'Settings updated!';
    updateStatusHeader();
  });
}

if (token) {
  enterApp();
}
