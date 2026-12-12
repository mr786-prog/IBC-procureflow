import { apiRequest, fetchCurrentUser, showToast } from "/static/shared/js/api.js?v=render-fast-20261201";
import { formatCurrency, formatDate, formatDateTime, renderStatusBadge } from "/static/shared/js/format.js";

function exportButtons(entity) {
  return `<span style="display:inline-flex;gap:6px;margin-right:8px;"><a class="btn btn-secondary btn-sm" href="/api/v1/exports/${entity}?format=xlsx" download="${entity}.xlsx">Excel</a><a class="btn btn-secondary btn-sm" href="/api/v1/exports/${entity}?format=pdf" download="${entity}.pdf">PDF</a></span>`;
}

let currentUser = null;
let currentPage = "dashboard";
let pageRenderSequence = 0;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function jsArg(value) {
  return JSON.stringify(String(value ?? ""))
    .replace(/&/g, "&amp;").replace(/</g, "\\u003c").replace(/>/g, "\\u003e")
    .replace(/"/g, "&quot;");
}

function renderPager(page, pageSize, total, changeFn) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return `<div style="display:flex;justify-content:space-between;align-items:center;padding:12px;border-top:1px solid #e2e8f0;">
    <span style="color:#64748b;font-size:13px;">${Number(total).toLocaleString()} records ,  page ${page} of ${pages}</span>
    <div style="display:flex;gap:8px;">
      <button class="btn btn-secondary btn-sm" onclick="${changeFn}(-1)" ${page <= 1 ? "disabled" : ""}>Previous</button>
      <button class="btn btn-secondary btn-sm" onclick="${changeFn}(1)" ${page >= pages ? "disabled" : ""}>Next</button>
    </div></div>`;
}

window.closeModal = function() {
  document.getElementById("app-modal").classList.remove("active");
};

window.openModal = function(title, contentHtml) {
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-content").innerHTML = contentHtml;
  document.getElementById("app-modal").classList.add("active");
};

// Initialize
document.addEventListener("DOMContentLoaded", async () => {
  currentUser = await fetchCurrentUser();
  if (!currentUser) return;
  
  if (currentUser.role !== "manager") {
    window.location.href = "/app/employee/";
    return;
  }

  document.getElementById("header-user-name").textContent = currentUser.full_name;
  document.getElementById("header-user-dept").textContent = `${currentUser.department_name || 'Admin'} (Manager)`;

  const profileHeader = document.querySelector(".user-profile-menu");
  if (profileHeader) {
    profileHeader.style.cursor = "pointer";
    profileHeader.title = "Click to view profile & settings";
    profileHeader.addEventListener("click", (e) => {
      if (e.target.id !== "btn-logout") {
        window.navigateTo("settings");
      }
    });
  }

  // Navigation Setup
  document.querySelectorAll(".nav-item").forEach(item => {
    item.addEventListener("click", () => {
      document.querySelectorAll(".nav-item").forEach(i => i.classList.remove("active"));
      item.classList.add("active");
      currentPage = item.dataset.page;
      renderCurrentPage();
    });
  });

  // Logout
  document.getElementById("btn-logout").addEventListener("click", async () => {
    await apiRequest("/api/v1/auth/logout", { method: "POST" });
    window.location.href = "/login";
  });

  renderCurrentPage();
});

async function renderCurrentPage() {
  const container = document.getElementById("page-container");
  const title = document.getElementById("current-page-title");
  const page = currentPage;
  const sequence = ++pageRenderSequence;
  window.__pageLoadController?.abort();
  window.__pageLoadController = new AbortController();
  const titles = {
    dashboard: "Dashboard Overview", approvals: "Approvals Inbox",
    requisitions: "Purchase Requisitions (PR)", enquiries: "Enquiries & Multi-Vendor Quotes",
    pos: "Purchase Orders (PO)", grns: "Goods Receipt Notes (GRN)",
    items: "Items Master", vendors: "Vendors Master", reports: "Reports & Analytics",
    lrs: "Lorry Receipts & Transport Payments", team: "Team & Access Control",
    settings: "System Settings", audit: "Audit Trail", trash: "Trash / Deleted Items"
  };
  title.textContent = titles[page] || "Loading";
  container.innerHTML = `
    <div aria-busy="true" aria-label="Loading ${escapeHtml(page)}" class="page-loading-view">
      <div class="page-header"><div style="height:22px;width:180px;background:#e9eef5;border-radius:6px"></div><div style="height:36px;width:120px;background:#e9eef5;border-radius:6px"></div></div>
      ${page === "dashboard" ? `<div class="metrics-grid">${Array.from({length:4}, () => `<div class="metric-card"><div style="height:12px;width:65%;background:#e9eef5;border-radius:6px"></div><div style="height:28px;width:38%;background:#e9eef5;border-radius:6px;margin-top:16px"></div></div>`).join("")}</div>` : ""}
      <div class="card"><div style="height:18px;width:32%;background:#e9eef5;border-radius:6px;margin-bottom:22px"></div>
        ${Array.from({length:6}, () => `<div style="height:14px;background:#f0f3f7;border-radius:6px;margin:15px 0"></div>`).join("")}
      </div>
    </div>`;

  try {
    switch (currentPage) {
      case "dashboard":
        title.textContent = "Dashboard Overview";
        await renderDashboard(container);
        break;
      case "approvals":
        title.textContent = "Approvals Inbox";
        await renderApprovals(container);
        break;
      case "requisitions":
        title.textContent = "Purchase Requisitions (PR)";
        await renderRequisitions(container);
        break;
      case "enquiries":
        title.textContent = "Enquiries & Multi-Vendor Quotes";
        await renderEnquiries(container);
        break;
      case "pos":
        title.textContent = "Purchase Orders (PO)";
        await renderPOs(container);
        break;
      case "grns":
        title.textContent = "Goods Receipt Notes (GRN)";
        await renderGRNs(container);
        break;
      case "items":
        title.textContent = "Items Master";
        await renderItems(container);
        break;
      case "vendors":
        title.textContent = "Vendors Master";
        await renderVendors(container);
        break;
      case "reports":
        title.textContent = "Reports & Analytics";
        await renderReports(container);
        break;
      case "lrs":
        title.textContent = "Lorry Receipts & Transport Payments";
        await renderLRs(container);
        break;
      case "team":
        title.textContent = "Team & Access Control";
        await renderTeam(container);
        break;
      case "settings":
        title.textContent = "System Settings";
        await renderSettings(container);
        break;
      case "audit":
        title.textContent = "Audit Trail";
        await renderAudit(container);
        break;
      case "trash":
        title.textContent = "Trash / Deleted Items";
        await renderTrash(container);
        break;
    }
    if (sequence !== pageRenderSequence) return;
    const exportEntity = { requisitions: "requisitions", enquiries: "enquiries", pos: "purchase-orders", grns: "grns", items: "items", vendors: "vendors", lrs: "lrs", team: "users", audit: "audit" }[page];
    const pageHeader = container.querySelector(".page-header");
    if (exportEntity && pageHeader && !pageHeader.innerHTML.includes("/api/v1/exports/")) pageHeader.insertAdjacentHTML("afterbegin", `<div>${exportButtons(exportEntity)}</div>`);
  } catch (err) {
    if (sequence !== pageRenderSequence || err.name === "AbortError") return;
    container.innerHTML = `<div class="card" style="color:var(--color-danger);">Error loading page: ${escapeHtml(err.message)}</div>`;
  }
}

// 1. DASHBOARD
async function renderDashboard(container) {
  const [summary, prs, pos] = await Promise.all([
    apiRequest("/api/v1/reports/summary"),
    apiRequest("/api/v1/requisitions?status=submitted"),
    apiRequest("/api/v1/purchase-orders?status=pending_approval")
  ]);

  const totalPending = (summary.prs_to_approve || 0) + (summary.pos_to_approve || 0);
  const badge = document.getElementById("badge-inbox-count");
  if (totalPending > 0) {
    badge.textContent = totalPending;
    badge.style.display = "inline-flex";
  } else {
    badge.style.display = "none";
  }

  container.innerHTML = `
    <div class="metrics-grid">
      <div class="metric-card">
        <span class="metric-label">PRs Awaiting Approval</span>
        <span class="metric-value" style="color:#d97706;">${summary.prs_to_approve}</span>
      </div>
      <div class="metric-card">
        <span class="metric-label">POs Awaiting Approval</span>
        <span class="metric-value" style="color:var(--color-primary);">${summary.pos_to_approve}</span>
      </div>
      <div class="metric-card">
        <span class="metric-label">Open Active POs</span>
        <span class="metric-value" style="color:#2563eb;">${summary.open_pos}</span>
      </div>
      <div class="metric-card">
        <span class="metric-label">Total Spend Commited</span>
        <span class="metric-value" style="color:#059669;">${formatCurrency(summary.total_spend)}</span>
      </div>
    </div>

    <div style="display:grid; grid-template-columns: 2fr 1fr; gap:20px;">
      <div class="card">
        <h3 style="margin-bottom:12px;">Immediate Action Required</h3>
        ${(prs.length === 0 && pos.length === 0) ? `
          <div style="padding:20px; text-align:center; color:#64748b;">
            All approval queues are clear!
          </div>
        ` : `
          <div class="table-responsive">
            <table class="table">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Document #</th>
                  <th>Details</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${prs.map(pr => `
                  <tr>
                    <td><span class="badge badge-submitted">PR</span></td>
                    <td><strong>${escapeHtml(pr.number)}</strong></td>
                    <td>${escapeHtml(pr.purpose)} (${escapeHtml(pr.requester_name)})</td>
                    <td>
                      ${pr.requested_by !== currentUser.id
                        ? `<button class="btn btn-primary btn-sm" onclick="approvePRModal(${jsArg(pr.id)}, ${jsArg(pr.number)})">Approve</button>`
                        : `<span style="font-size:11px;color:#64748b;margin-right:6px;">Own PR</span>`}
                      <button class="btn btn-danger btn-sm" onclick="rejectPRModal(${jsArg(pr.id)}, ${jsArg(pr.number)})">Reject</button>
                    </td>
                  </tr>
                `).join("")}
                ${pos.map(po => `
                  <tr>
                    <td><span class="badge badge-pending_approval">PO</span></td>
                    <td><strong>${escapeHtml(po.number)}</strong></td>
                    <td>${escapeHtml(po.vendor_name)} - ${formatCurrency(po.grand_total)}</td>
                    <td>
                      ${po.created_by !== currentUser.id
                        ? `<button class="btn btn-primary btn-sm" onclick="approvePOModal(${jsArg(po.id)}, ${jsArg(po.number)})">Approve</button>`
                        : `<span style="font-size:11px;color:#64748b;">Own PO</span>`}
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        `}
      </div>

      <div class="card">
        <h3 style="margin-bottom:12px;">Recent Audit Activity</h3>
        <div style="display:flex; flex-direction:column; gap:10px; font-size:0.8rem;">
          ${summary.recent_activity.map(act => `
            <div style="border-bottom:1px solid #f1f5f9; padding-bottom:6px;">
              <div style="font-weight:600; color:#0f172a;">${escapeHtml(act.action)}</div>
              <div style="color:#64748b;">By: ${escapeHtml(act.actor_email)} ,  ${formatDateTime(act.occurred_at)}</div>
            </div>
          `).join("")}
        </div>
      </div>
    </div>
  `;
}

// 2. APPROVALS INBOX
async function renderApprovals(container) {
  const [prs, pos] = await Promise.all([
    apiRequest("/api/v1/requisitions?status=submitted"),
    apiRequest("/api/v1/purchase-orders?status=pending_approval")
  ]);

  container.innerHTML = `
    <div class="card">
      <h3 style="margin-bottom:16px;">Requisitions Awaiting Your Approval</h3>
      ${prs.length === 0 ? '<p style="color:#64748b;">No requisitions pending approval.</p>' : `
        <div class="table-responsive">
          <table class="table">
            <thead>
              <tr>
                <th>PR Number</th>
                <th>Requester</th>
                <th>Department</th>
                <th>Required By</th>
                <th>Purpose</th>
                <th>Lines</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${prs.map(r => `
                <tr>
                  <td><strong>${escapeHtml(r.number)}</strong></td>
                  <td>${escapeHtml(r.requester_name)}</td>
                  <td>${escapeHtml(r.department_name)}</td>
                  <td>${formatDate(r.required_by)}</td>
                  <td>${escapeHtml(r.purpose)}</td>
                  <td>${r.line_count} item(s)</td>
                  <td>
                    <button class="btn btn-secondary btn-sm" onclick="viewPRDetail('${r.id}')">View</button>
                    ${r.requested_by !== currentUser.id
                      ? `<button class="btn btn-primary btn-sm" onclick="approvePRModal(${jsArg(r.id)}, ${jsArg(r.number)})">Approve</button>`
                      : `<span style="font-size:11px;color:#64748b;margin:0 4px;">Awaiting another manager</span>`}
                    <button class="btn btn-danger btn-sm" onclick="rejectPRModal(${jsArg(r.id)}, ${jsArg(r.number)})">Reject</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `}
    </div>

    <div class="card">
      <h3 style="margin-bottom:16px;">Purchase Orders Awaiting Your Approval</h3>
      ${pos.length === 0 ? '<p style="color:#64748b;">No POs pending approval.</p>' : `
        <div class="table-responsive">
          <table class="table">
            <thead>
              <tr>
                <th>PO Number</th>
                <th>Vendor</th>
                <th>Created By</th>
                <th>Order Date</th>
                <th>Grand Total</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${pos.map(p => `
                <tr>
                  <td><strong>${escapeHtml(p.number)}</strong> (Rev ${p.revision})</td>
                  <td>${escapeHtml(p.vendor_name)}</td>
                  <td>${escapeHtml(p.creator_name)}</td>
                  <td>${formatDate(p.order_date)}</td>
                  <td><strong>${formatCurrency(p.grand_total)}</strong></td>
                  <td>
                    <button class="btn btn-secondary btn-sm" onclick="viewPODetail('${p.id}')">View</button>
                    ${p.created_by !== currentUser.id
                      ? `<button class="btn btn-primary btn-sm" onclick="approvePOModal(${jsArg(p.id)}, ${jsArg(p.number)})">Approve</button>`
                      : `<span style="font-size:11px;color:#64748b;margin:0 4px;">Awaiting another manager</span>`}
                    <button class="btn btn-danger btn-sm" onclick="cancelPOModal(${jsArg(p.id)}, ${jsArg(p.number)})">Reject</button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;
}

// 3. REQUISITIONS
async function renderRequisitions(container) {
  window.prsPage = window.prsPage || 1;
  const data = await apiRequest(`/api/v1/requisitions?page=${window.prsPage}&page_size=50`);
  if (data.items.length === 0 && data.page > 1) { window.prsPage = data.page - 1; return renderRequisitions(container); }
  const prs = data.items;

  container.innerHTML = `
    <div class="page-header">
      <div>${exportButtons('requisitions')}</div>
      <div style="display:flex; gap:10px;">
        <button class="btn btn-primary" onclick="openCreatePRModal()">+ New Requisition</button>
      </div>
    </div>

    <div class="card">
      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>PR Number</th>
              <th>Department</th>
              <th>Requester</th>
              <th>Vendor</th>
              <th>Required By</th>
              <th>Priority</th>
              <th>Status</th>
              <th>Lines</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${prs.length === 0 ? '<tr><td colspan="9" style="text-align:center; color:#64748b;">No purchase requisitions yet.</td></tr>' : prs.map(r => `
              <tr>
                <td><strong>${escapeHtml(r.number)}</strong></td>
                <td>${escapeHtml(r.department_name)}</td>
                <td>${escapeHtml(r.requester_name)}</td>
                <td>${escapeHtml(r.vendor_name || '-')}</td>
                <td>${formatDate(r.required_by)}</td>
                <td><span style="text-transform:capitalize; font-weight:600;">${escapeHtml(r.priority)}</span></td>
                <td>${renderStatusBadge(r.status)}</td>
                <td>${r.line_count} items</td>
                <td style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button class="btn btn-secondary btn-sm" onclick="viewPRDetail('${r.id}')">View</button>
                  ${r.status === 'draft' ? `<button class="btn btn-primary btn-sm" onclick="submitPRAction('${r.id}')">Submit</button>` : ''}
                  ${r.status === 'submitted' && r.requested_by !== currentUser.id ? `<button class="btn btn-primary btn-sm" onclick="approvePRModal(${jsArg(r.id)}, ${jsArg(r.number)})">Approve</button><button class="btn btn-danger btn-sm" onclick="rejectPRModal(${jsArg(r.id)}, ${jsArg(r.number)})">Reject</button>` : ''}
                  ${['approved', 'in_progress'].includes(r.status) ? `<button class="btn btn-primary btn-sm" onclick="createEnquiryFromPRModal('${r.id}')">Create Enquiry</button>` : ''}
                  <button class="btn btn-danger btn-sm" onclick="deletePRAction(${jsArg(r.id)}, ${jsArg(r.number)})">Delete</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      ${renderPager(data.page, data.page_size, data.total, "changePRsPage")}
    </div>
  `;
}

window.changePRsPage = function(delta) {
  window.prsPage = Math.max(1, (window.prsPage || 1) + delta);
  renderCurrentPage();
};

window.managerItemsPage = 1;
window.managerItemsQuery = "";
window.changeItemsPage = async function(delta) {
  const page = Math.max(1, (window.managerItemsPage ?? 1) + delta);
  const query = new URLSearchParams({active_only:"false",page:String(page),page_size:"100"});
  if (window.managerItemsQuery) query.set("q", window.managerItemsQuery);
  const data = await apiRequest(`/api/v1/items?${query}`);
  window.managerItemsPage = page;
  const body = document.querySelector("#items-table tbody");
  if (body) body.innerHTML = renderItemRows(data.items);
  const controls = document.getElementById("items-page-controls");
  if (controls) controls.innerHTML = `<span>${data.total.toLocaleString()} items, page ${page}</span><div style="display:flex;gap:8px;"><button class="btn btn-secondary btn-sm" onclick="changeItemsPage(-1)" ${page<=1?'disabled':''}>Previous</button><button class="btn btn-secondary btn-sm" onclick="changeItemsPage(1)" ${page*data.page_size>=data.total?'disabled':''}>Next</button></div>`;
};

// 4. ENQUIRIES (RFQ)
async function renderEnquiries(container) {
  window.enquiriesPage = window.enquiriesPage || 1;
  const data = await apiRequest(`/api/v1/enquiries?page=${window.enquiriesPage}&page_size=50`);
  if (data.items.length === 0 && data.page > 1) { window.enquiriesPage = data.page - 1; return renderEnquiries(container); }
  const enquiries = data.items;

  container.innerHTML = `
    <div class="page-header">
      <div>${exportButtons('enquiries')}</div>
      <button class="btn btn-primary" onclick="openCreateEnquiryModal()">+ Create Enquiry</button>
    </div>

    <div class="card">
      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>Enquiry #</th>
              <th>Subject</th>
              <th>Invited Vendors</th>
              <th>Awarded To</th>
              <th>Status</th>
              <th>Created By</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${enquiries.length === 0 ? '<tr><td colspan="7" style="text-align:center; color:#64748b;">No enquiries yet.</td></tr>' : enquiries.map(e => `
              <tr>
                <td><strong>${escapeHtml(e.number)}</strong></td>
                <td>${escapeHtml(e.subject)}</td>
                <td>${e.vendor_count} vendor(s)</td>
                <td>${e.awarded_vendor_name ? `<strong>${escapeHtml(e.awarded_vendor_name)}</strong>` : '-'}</td>
                <td>${renderStatusBadge(e.status)}</td>
                <td>${escapeHtml(e.creator_name)}</td>
                <td style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button class="btn btn-secondary btn-sm" onclick="viewEnquiryDetail('${e.id}')">Quotes / Award</button>
                  ${e.status === 'awarded' ? `<button class="btn btn-primary btn-sm" onclick="convertEnquiryToPO('${e.id}', ${jsArg(e.number)})">Convert to PO</button>` : ''}
                  <button class="btn btn-danger btn-sm" onclick="deleteEnquiryAction(${jsArg(e.id)}, ${jsArg(e.number)})">Delete</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      ${renderPager(data.page, data.page_size, data.total, "changeEnquiriesPage")}
    </div>
  `;
}

window.changeEnquiriesPage = function(delta) {
  window.enquiriesPage = Math.max(1, (window.enquiriesPage || 1) + delta);
  renderCurrentPage();
};

window.openCreateEnquiryModal = async function() {
  const [prsData, vendors] = await Promise.all([
    apiRequest("/api/v1/requisitions?status=approved,in_progress&page=1&page_size=500"),
    apiRequest("/api/v1/vendors")
  ]);
  const prs = prsData.items || prsData;
  if (!vendors.length) { showToast("Add a vendor before creating an enquiry.", "error"); return; }
  const openPRs = prs.filter(p => ["approved", "in_progress"].includes(p.status));
  openModal("Create Enquiry", `<form id="mgr-enq-form">
    <div class="form-group"><label class="form-label">Approved Requisition (optional)</label><select id="mgr-enq-pr" class="form-select"><option value="">Create a manual enquiry</option>${openPRs.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.number)} - ${escapeHtml(p.purpose)}</option>`).join("")}</select></div>
    <div class="form-group"><label class="form-label">Subject</label><input id="mgr-enq-subject" class="form-input" placeholder="Request for quotation"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 8px;">
      <h4 style="margin:0;">Items to Quote</h4>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn btn-secondary btn-sm" onclick="addMgrEnqLineRow()">+ Catalogue Item</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addCustomMgrEnqLineRow()">+ Custom Item</button>
      </div>
    </div>
    <div id="mgr-enq-lines-container"></div>
    <div class="form-group"><label class="form-label">Invite Vendors *</label><input type="search" class="form-input" style="margin-bottom:6px;" placeholder="Type to filter vendors..." oninput="filterVendorCheckboxes('mgr-enq-vendor-list', this.value)"><div id="mgr-enq-vendor-list" style="max-height:200px;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:2px;">${vendors.map(v => `<label style="display:flex;align-items:center;gap:6px;padding:5px 8px;border-radius:4px;cursor:pointer;"><input type="checkbox" name="mgr-enq-vendor" value="${escapeHtml(v.id)}"> <span>${escapeHtml(v.name)}</span></label>`).join("")}</div></div>
    <div style="display:flex;justify-content:flex-end;gap:8px"><button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary">Create Enquiry</button></div></form>`);
  addMgrEnqLineRow();
  document.getElementById("mgr-enq-form").addEventListener("submit", async e => {
    e.preventDefault();
    const vendor_ids = [...document.querySelectorAll('input[name="mgr-enq-vendor"]:checked')].map(x => x.value);
    if (!vendor_ids.length) return showToast("Select at least one vendor.", "error");
    const requisition_id = document.getElementById("mgr-enq-pr").value;
    const lines = [];
    document.querySelectorAll("#mgr-enq-lines-container .mgr-enq-line-row").forEach(r => {
      const item_name = r.querySelector(".mgr-pr-name").value.trim();
      const quantity = parseFloat(r.querySelector(".mgr-pr-qty").value) || 0;
      const unit = r.querySelector(".mgr-pr-unit").value.trim() || "Nos";
      if (item_name && quantity > 0) {
        lines.push({ item_id: r.querySelector(".mgr-pr-item").value || null, item_name, quantity, unit });
      }
    });
    if (!requisition_id && !lines.length) return showToast("Add at least one item or select an approved requisition.", "error");
    try {
      const result = await apiRequest("/api/v1/enquiries", {
        method: "POST",
        body: JSON.stringify({
          requisition_id: requisition_id || null,
          subject: document.getElementById("mgr-enq-subject").value,
          vendor_ids,
          lines: requisition_id ? [] : lines
        })
      });
      showToast(`Enquiry ${result.number} created.`, "success");
      closeModal();
      renderCurrentPage();
    } catch (_) {}
  });
};

let mgrEnqRowCounter = 0;

window.addMgrEnqLineRow = function() {
  const container = document.getElementById("mgr-enq-lines-container");
  if (!container) return;
  const rowId = "mgr-enq-row-" + (++mgrEnqRowCounter);
  const div = document.createElement("div");
  div.className = "mgr-enq-line-row";
  div.id = rowId;
  div.style.cssText = "display:grid; grid-template-columns: 2.5fr 1fr 1fr auto; gap:8px; align-items:end; margin-bottom:8px; padding:8px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px;";
  div.innerHTML = `
    <div>
      <label class="form-label" style="font-size:10px;">Catalogue Item</label>
      <div style="position:relative;">
        <input type="search" class="form-input mgr-pr-catalogue-input" style="padding-right:36px;" placeholder="Select an item..." onfocus="openMgrPRCatalogue(this, '${rowId}')" oninput="searchMgrPRCatalogue(this, '${rowId}')" autocomplete="off">
        <button type="button" aria-label="Show item list" onclick="toggleMgrPRCatalogue('${rowId}')" style="position:absolute;right:3px;top:3px;height:30px;width:30px;border:0;background:transparent;cursor:pointer;font-size:16px;color:#475569;">&#9662;</button>
        <div class="mgr-pr-catalogue-menu" hidden style="position:absolute;z-index:20;top:100%;left:0;right:0;max-height:240px;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:6px;box-shadow:0 8px 20px #0002;"></div>
      </div>
      <input type="hidden" class="mgr-pr-item" value="">
      <input type="text" class="form-input mgr-pr-name" style="margin-top:4px;" placeholder="Item name" required>
      <input type="hidden" class="mgr-pr-part" value="">
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Quantity *</label>
      <input type="number" class="form-input mgr-pr-qty" value="1" min="0.01" step="0.01" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Unit *</label>
      <input type="text" class="form-input mgr-pr-unit" value="Nos" required>
    </div>
    <div>
      <button type="button" class="btn btn-danger btn-sm" onclick="document.getElementById('${rowId}').remove()">Remove</button>
    </div>
  `;
  container.appendChild(div);
};

window.addCustomMgrEnqLineRow = function() {
  const container = document.getElementById("mgr-enq-lines-container");
  if (!container) return;
  const rowId = "mgr-enq-row-" + (++mgrEnqRowCounter);
  const div = document.createElement("div");
  div.className = "mgr-enq-line-row";
  div.id = rowId;
  div.style.cssText = "display:grid; grid-template-columns: 2.5fr 1fr 1fr auto; gap:8px; align-items:end; margin-bottom:8px; padding:8px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px;";
  div.innerHTML = `
    <div>
      <label class="form-label" style="font-size:10px; color:var(--color-primary);">Custom Item *</label>
      <input type="text" class="form-input mgr-pr-name" placeholder="Describe item needed" required>
      <input type="hidden" class="mgr-pr-item" value="">
      <input type="hidden" class="mgr-pr-part" value="">
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Quantity *</label>
      <input type="number" class="form-input mgr-pr-qty" value="1" min="0.01" step="0.01" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Unit *</label>
      <input type="text" class="form-input mgr-pr-unit" value="Nos" required>
    </div>
    <div>
      <button type="button" class="btn btn-danger btn-sm" onclick="document.getElementById('${rowId}').remove()">Remove</button>
    </div>
  `;
  container.appendChild(div);
};

window.createEnquiryFromPRModal = async function(prId) {
  const [pr, vendors] = await Promise.all([apiRequest(`/api/v1/requisitions/${prId}`), apiRequest('/api/v1/vendors')]);
  if (!vendors.length) { showToast('Add a vendor before creating an enquiry.', 'error'); return; }
  openModal(`Create Enquiry from ${pr.number}`, `<form id="pr-enquiry-form">
    <div class="form-group"><label class="form-label">Enquiry Subject *</label><input id="enq-subject" class="form-input" required value="RFQ for ${escapeHtml(pr.number)}"></div>
    <div class="form-group"><label class="form-label">Invite Vendors *</label><input type="search" class="form-input" style="margin-bottom:6px;" placeholder="Type to filter vendors..." oninput="filterVendorCheckboxes('pr-enq-vendor-list', this.value)"><div id="pr-enq-vendor-list" style="max-height:200px;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:2px;">${vendors.map(v=>`<label style="display:flex;align-items:center;gap:6px;padding:5px 8px;border-radius:4px;cursor:pointer;"><input type="checkbox" name="pr-enq-vendor" value="${escapeHtml(v.id)}"> <span>${escapeHtml(v.name)}</span></label>`).join('')}</div></div>
    <div style="margin:12px 0;"><strong>Requisition lines</strong><ul>${pr.lines.filter(l=>l.procure_status==='open').map(l=>`<li>${escapeHtml(l.item_name_snapshot)} - ${l.quantity} ${escapeHtml(l.unit)}</li>`).join('') || '<li>No open requisition lines remain.</li>'}</ul></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;"><button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary">Create Enquiry</button></div></form>`);
  document.getElementById('pr-enquiry-form').addEventListener('submit', async e=>{e.preventDefault(); const vendor_ids=[...document.querySelectorAll('input[name="pr-enq-vendor"]:checked')].map(x=>x.value); if(!vendor_ids.length){showToast('Select at least one vendor.','error');return;} try {const result=await apiRequest('/api/v1/enquiries',{method:'POST',body:JSON.stringify({subject:document.getElementById('enq-subject').value,requisition_id:prId,vendor_ids})});showToast(`Enquiry ${result.number} created.`, 'success');closeModal();currentPage='enquiries';document.querySelectorAll('.nav-item').forEach(i=>i.classList.toggle('active',i.dataset.page==='enquiries'));renderCurrentPage();}catch(err){}});
};

window.viewPRDetail = async function(prId) {
  const pr = await apiRequest(`/api/v1/requisitions/${prId}`);
  openModal(`Requisition ${pr.number}`, `<p><strong>${escapeHtml(pr.purpose)}</strong> ,  ${escapeHtml(pr.department_name || '')}</p><p>Status: ${renderStatusBadge(pr.status)} ,  Required by ${formatDate(pr.required_by)}</p><div class="table-responsive"><table class="table"><thead><tr><th>Item</th><th>Quantity</th><th>Unit</th><th>Procurement</th></tr></thead><tbody>${pr.lines.map(line=>`<tr><td>${escapeHtml(line.item_name_snapshot)}</td><td>${line.quantity}</td><td>${escapeHtml(line.unit)}</td><td>${escapeHtml(line.procure_status)}</td></tr>`).join('')}</tbody></table></div>`);
};

window.convertEnquiryToPO = async function(enquiryId, number) {
  const enq = await apiRequest(`/api/v1/enquiries/${enquiryId}`);
  const awarded = enq.vendors.find(v=>v.vendor_id === enq.awarded_vendor_id);
  const quotedLineIds = new Set((awarded?.quotes || []).map(q=>q.enquiry_line_id));
  const complete = enq.lines.length > 0 && enq.lines.every(l=>quotedLineIds.has(l.id));
  if (!awarded || !complete) {
    showToast('Record a complete quote for the awarded vendor before converting to a PO.', 'error');
    if (awarded) recordVendorQuote(enquiryId, awarded.vendor_id, awarded.vendor_name);
    return;
  }
  openModal(`Convert ${number} to Purchase Order`, `<form id="convert-enq-po-form"><p>The awarded vendor and its quoted line rates will be copied into a PO draft.</p><div class="form-group"><label class="form-label">Expected Delivery Date</label><input id="enq-po-delivery" type="date" class="form-input"></div><div style="display:flex;justify-content:flex-end;gap:8px;"><button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary">Create PO Draft</button></div></form>`);
  document.getElementById('convert-enq-po-form').addEventListener('submit',async e=>{e.preventDefault();try{const result=await apiRequest(`/api/v1/enquiries/${enquiryId}/convert-to-po`,{method:'POST',body:JSON.stringify({delivery_date:document.getElementById('enq-po-delivery').value||null})});showToast(`PO ${result.number} created as draft.`, 'success');closeModal();currentPage='pos';document.querySelectorAll('.nav-item').forEach(i=>i.classList.toggle('active',i.dataset.page==='pos'));renderCurrentPage();}catch(err){}});
};

window.viewEnquiryDetail = async function(enquiryId) {
  const enq = await apiRequest(`/api/v1/enquiries/${enquiryId}`);
  const lineNames = Object.fromEntries(enq.lines.map(l=>[l.id,l.item_name_snapshot]));
  const quoteEditable = ['draft', 'sent', 'quoted'].includes(enq.status);
  openModal(`Enquiry ${enq.number}`, `<p><strong>${escapeHtml(enq.subject)}</strong> ,  ${renderStatusBadge(enq.status)}</p>
    <div style="display:flex;gap:8px;margin:8px 0 12px;">
      <a class="btn btn-secondary btn-sm" href="/api/v1/enquiries/${enquiryId}/export?format=pdf" download>Download RFQ (PDF)</a>
      <a class="btn btn-secondary btn-sm" href="/api/v1/enquiries/${enquiryId}/export?format=xlsx" download>Download RFQ (Excel)</a>
    </div>
    <h4>Enquiry Lines</h4>
    <div class="table-responsive" style="margin-top:8px;">
      <table class="table"><thead><tr><th>Item</th><th>Qty</th><th>Unit</th><th>Action</th></tr></thead><tbody>
        ${enq.lines.map(l=>`<tr><td><strong>${escapeHtml(l.item_name_snapshot)}</strong></td><td>${l.quantity}</td><td>${escapeHtml(l.unit)}</td><td>${['draft','sent'].includes(enq.status) ? `<button class="btn btn-danger btn-sm" onclick="deleteEnquiryLine(${jsArg(enq.id)}, ${jsArg(l.id)}, ${jsArg(l.item_name_snapshot)})">Delete</button>` : '-'}</td></tr>`).join('')}
      </tbody></table>
    </div>
    <h4 style="margin-top:16px;">Vendor Quotes</h4>
    <div class="table-responsive"><table class="table"><thead><tr><th>Vendor</th><th>Quoted lines</th><th>Quote total</th><th>Action</th></tr></thead><tbody>
    ${enq.vendors.map(v=>{
      const quotedLineIds = new Set(v.quotes.map(q=>q.enquiry_line_id));
      const complete = enq.lines.length > 0 && enq.lines.every(l=>quotedLineIds.has(l.id));
      const isAwardedVendor = enq.status === 'awarded' && enq.awarded_vendor_id === v.vendor_id;
      const canEditQuote = quoteEditable || (isAwardedVendor && !complete);
      const canAward = enq.status === 'quoted' && complete;
      const canConvert = isAwardedVendor && complete;
      const total=v.quotes.reduce((sum,q)=>sum+(Number(q.quoted_rate||0)*Number(enq.lines.find(l=>l.id===q.enquiry_line_id)?.quantity||0)),0);
      const quoteSummary = v.quotes.map(q=>`${escapeHtml(lineNames[q.enquiry_line_id]||'Item')}: ${formatCurrency(q.quoted_rate)}${q.tax_percent ? ` + ${escapeHtml(q.tax_percent)}% GST` : ''}${q.lead_time_days ? ` ,  ${escapeHtml(q.lead_time_days)}d` : ''}`).join('<br>') || 'No quote recorded';
      return `<tr><td><strong>${escapeHtml(v.vendor_name)}</strong><br><small style="color:#64748b;">${v.quotes.length}/${enq.lines.length} lines quoted</small><br><a href="/api/v1/enquiries/${enquiryId}/export?format=pdf&vendor_id=${v.vendor_id}" download style="font-size:11px;">Download RFQ for this vendor</a></td><td>${quoteSummary}</td><td>${formatCurrency(total)}</td><td style="display:flex;gap:6px;flex-wrap:wrap;">
        ${canEditQuote ? `<button class="btn btn-secondary btn-sm" onclick="recordVendorQuote('${enquiryId}', ${jsArg(v.vendor_id)}, ${jsArg(v.vendor_name)})">Record Quote</button>` : ''}
        ${canAward ? `<button class="btn btn-primary btn-sm" onclick="awardEnquiryVendor('${enquiryId}', ${jsArg(v.vendor_id)})">Award</button>` : ''}
        ${isAwardedVendor ? '<span class="badge badge-approved">Awarded</span>' : ''}
        ${canConvert ? `<button class="btn btn-primary btn-sm" onclick="convertEnquiryToPO('${enquiryId}', ${jsArg(enq.number)})">Convert to PO</button>` : ''}
      </td></tr>`;
    }).join('')}
    </tbody></table></div>`);
};

window.deleteEnquiryLine = async function(enquiryId, lineId, itemName) {
  if (!confirm(`Delete line item "${itemName}" from this enquiry?`)) return;
  try {
    await apiRequest(`/api/v1/enquiries/${enquiryId}/lines/${lineId}`, { method: "DELETE" });
    showToast("Line item deleted.", "success");
    await viewEnquiryDetail(enquiryId);
    renderCurrentPage();
  } catch (_) {}
};

window.deleteEnquiryAction = async function(enquiryId, enquiryNumber) {
  if (!confirm(`Delete enquiry ${enquiryNumber}? This cannot be undone.`)) return;
  try {
    await apiRequest(`/api/v1/enquiries/${enquiryId}`, { method: "DELETE" });
    showToast("Enquiry deleted.", "success");
    renderCurrentPage();
  } catch (_) {}
};

window.awardEnquiryVendor = async function(enquiryId, vendorId) {
  try { await apiRequest(`/api/v1/enquiries/${enquiryId}/award`,{method:'POST',body:JSON.stringify({vendor_id:vendorId})});showToast('Vendor awarded to enquiry.','success');closeModal();renderCurrentPage();} catch(err){}
};

window.recordVendorQuote = async function(enquiryId, vendorId, vendorName) {
  const enq = await apiRequest(`/api/v1/enquiries/${enquiryId}`);
  openModal(`Record Quote ,  ${vendorName}`, `<form id="vendor-quote-form">
    <div class="form-grid-2">
      <div class="form-group"><label class="form-label">Quote Reference</label><input id="vq-reference" class="form-input" placeholder="Vendor quote / email ref"></div>
      <div class="form-group"><label class="form-label">Payment Terms</label><input id="vq-terms" class="form-input" placeholder="30 Days Net"></div>
    </div>
    <div class="table-responsive"><table class="table"><thead><tr><th>Item</th><th>Qty</th><th>Rate (INR)</th><th>GST %</th><th>Lead Time (days)</th><th>Notes</th></tr></thead><tbody>
      ${enq.lines.map(line=>`<tr>
        <td><strong>${escapeHtml(line.item_name_snapshot)}</strong><br><small style="color:#64748b;">${escapeHtml(line.unit)}</small><input type="hidden" class="vq-line-id" value="${escapeHtml(line.id)}"></td>
        <td>${line.quantity} ${escapeHtml(line.unit)}</td>
        <td><input type="number" class="form-input vq-rate" min="0" step="0.01" value="0" required style="width:110px;"></td>
        <td><input type="number" class="form-input vq-tax" min="0" max="100" step="0.01" value="18" required style="width:80px;"></td>
        <td><input type="number" class="form-input vq-lead" min="0" step="1" value="" style="width:90px;"></td>
        <td><input type="text" class="form-input vq-notes" placeholder="Optional" style="width:150px;"></td>
      </tr>`).join('')}
    </tbody></table></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;"><button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary">Save Quote</button></div>
  </form>`);
  document.getElementById('vendor-quote-form').addEventListener('submit', async e=>{
    e.preventDefault();
    const quotes = [...document.querySelectorAll('#vendor-quote-form tbody tr')].map(row=>({
      enquiry_line_id: row.querySelector('.vq-line-id').value,
      quoted_rate: Number(row.querySelector('.vq-rate').value),
      tax_percent: Number(row.querySelector('.vq-tax').value),
      lead_time_days: row.querySelector('.vq-lead').value === '' ? null : Number(row.querySelector('.vq-lead').value),
      notes: row.querySelector('.vq-notes').value.trim() || null,
    }));
    if (quotes.some(q=>!Number.isFinite(q.quoted_rate) || q.quoted_rate < 0 || !Number.isFinite(q.tax_percent))) {
      showToast('Enter valid rates and tax percentages for every line.', 'error');
      return;
    }
    try {
      await apiRequest(`/api/v1/enquiries/${enquiryId}/quotes`, {
        method:'PUT',
        body:JSON.stringify({
          vendor_id: vendorId,
          quote_reference: document.getElementById('vq-reference').value.trim() || null,
          payment_terms: document.getElementById('vq-terms').value.trim() || null,
          quotes,
        })
      });
      showToast('Vendor quote recorded.', 'success');
      closeModal();
      renderCurrentPage();
    } catch(err) {}
  });
};

// 5. PURCHASE ORDERS
async function renderPOs(container) {
  window.posPage = window.posPage || 1;
  const posData = await apiRequest(`/api/v1/purchase-orders?page=${window.posPage}&page_size=50`);
  if (posData.items.length === 0 && posData.page > 1) { window.posPage = posData.page - 1; return renderPOs(container); }
  const pos = posData.items;
  const poIds = pos.map(p => p.id).join(",");
  const lrsData = poIds ? await apiRequest(`/api/v1/lrs?po_ids=${poIds}&page=1&page_size=500`) : { items: [] };
  const lrsByPo = (lrsData.items || []).reduce((map,lr)=>{ (map[lr.purchase_order_id] ||= []).push(lr); return map; }, {});

  container.innerHTML = `
    <div class="page-header">
      <div>${exportButtons('purchase-orders')}</div>
      <button class="btn btn-primary" onclick="openCreatePOModal()">+ Create Purchase Order</button>
    </div>

    <div class="card">
      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>PO Number</th>
              <th>Vendor</th>
              <th>Order Date</th>
              <th>Delivery Date</th>
              <th>Subtotal</th>
              <th>Grand Total</th>
              <th>Transport LRs</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${pos.length === 0 ? '<tr><td colspan="9" style="text-align:center; color:#64748b;">No purchase orders yet.</td></tr>' : pos.map(p => `
              <tr>
                <td><strong>${escapeHtml(p.number)}</strong> (Rev ${p.revision})</td>
                <td><strong>${escapeHtml(p.vendor_name)}</strong></td>
                <td>${formatDate(p.order_date)}</td>
                <td>${formatDate(p.delivery_date)}</td>
                <td>${formatCurrency(p.subtotal)}</td>
                <td><strong>${formatCurrency(p.grand_total)}</strong></td>
                <td>${(lrsByPo[p.id]||[]).map(lr=>`<div>${escapeHtml(lr.number)} ,  ${escapeHtml(lr.payment_status)}${lr.document_filename?` ,  <a href="/api/v1/lrs/${lr.id}/document">LR document</a>`:''}</div>`).join('')||'-'}</td>
                <td>${renderStatusBadge(p.status)}</td>
                <td style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button class="btn btn-secondary btn-sm" onclick="viewPODetail('${p.id}')">View</button>
                  <a href="/api/v1/purchase-orders/${p.id}/print" target="_blank" class="btn btn-secondary btn-sm">Letterhead</a>
                  ${p.status === 'draft' ? `<button class="btn btn-primary btn-sm" onclick="submitPOAction('${p.id}')">Submit</button>` : ''}
                  ${p.status === 'pending_approval' && p.created_by !== currentUser.id ? `<button class="btn btn-primary btn-sm" onclick="approvePOModal(${jsArg(p.id)}, ${jsArg(p.number)})">Approve</button>` : ''}
                  ${p.status === 'approved' ? `<button class="btn btn-primary btn-sm" onclick="markSentPOAction('${p.id}')">Mark Sent</button>` : ''}
                  <button class="btn btn-danger btn-sm" onclick="deletePOAction(${jsArg(p.id)}, ${jsArg(p.number)})">Delete</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      ${renderPager(posData.page, posData.page_size, posData.total, "changePOsPage")}
    </div>
  `;
}

window.changePOsPage = function(delta) {
  window.posPage = Math.max(1, (window.posPage || 1) + delta);
  renderCurrentPage();
};

// 6. GOODS RECEIPT (GRN)
async function renderGRNs(container) {
  window.grnsPage = window.grnsPage || 1;
  const grnsData = await apiRequest(`/api/v1/grns?page=${window.grnsPage}&page_size=50`);
  if (grnsData.items.length === 0 && grnsData.page > 1) { window.grnsPage = grnsData.page - 1; return renderGRNs(container); }
  const grns = grnsData.items;
  const poIds = [...new Set(grns.map(g => g.purchase_order_id))].join(",");
  const lrsData = poIds ? await apiRequest(`/api/v1/lrs?po_ids=${poIds}&page=1&page_size=500`) : { items: [] };
  const lrsByPo = (lrsData.items || []).reduce((map,lr)=>{ (map[lr.purchase_order_id] ||= []).push(lr); return map; }, {});

  container.innerHTML = `
    <div class="page-header">
      <div style="display:flex;gap:8px;align-items:center;">${exportButtons('grns')}<button class="btn btn-secondary btn-sm" onclick="navigateTo('lrs')">Manage LRs</button></div>
      <button class="btn btn-primary" onclick="openCreateGRNModal()">+ Post GRN</button>
    </div>

    <div class="card">
      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>GRN Number</th>
              <th>PO Number</th>
              <th>Vendor</th>
              <th>Received Date</th>
              <th>Transporter / LR</th>
              <th>Attached transport docs</th>
              <th>Received By</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${grns.length === 0 ? '<tr><td colspan="9" style="text-align:center; color:#64748b;">No goods receipts posted yet.</td></tr>' : grns.map(g => `
              <tr>
                <td><strong>${escapeHtml(g.number)}</strong></td>
                <td>${escapeHtml(g.po_number)}</td>
                <td>${escapeHtml(g.vendor_name)}</td>
                <td>${formatDate(g.received_date)}</td>
                <td>${escapeHtml(g.transporter || '-')} / ${escapeHtml(g.lr_number || '-')}</td>
                <td>${(lrsByPo[g.purchase_order_id]||[]).map(lr=>`<div><strong>${escapeHtml(lr.number)}</strong> ,  ${escapeHtml(lr.transporter_name||'Transporter pending')}${lr.document_filename?` ,  <a href="/api/v1/lrs/${lr.id}/document">Document</a>`:''}</div>`).join('') || '<span style="color:#64748b;">No LR attached</span>'}</td>
                <td>${escapeHtml(g.receiver_name)}</td>
                <td>${renderStatusBadge(g.status)}</td>
                <td>
                  <button class="btn btn-secondary btn-sm" onclick="viewGRNDetail('${g.id}')">View</button>
                  <button class="btn btn-danger btn-sm" onclick="deleteGRNAction(${jsArg(g.id)}, ${jsArg(g.number)})">Delete</button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      ${renderPager(grnsData.page, grnsData.page_size, grnsData.total, "changeGRNsPage")}
    </div>
  `;
}

window.changeGRNsPage = function(delta) {
  window.grnsPage = Math.max(1, (window.grnsPage || 1) + delta);
  renderCurrentPage();
};

window.deleteGRNAction = async function(grnId, grnNumber) {
  if (!confirm(`Delete GRN ${grnNumber}? It will be moved to Trash for 15 days.`)) return;
  try {
    await apiRequest(`/api/v1/grns/${grnId}`, { method: "DELETE" });
    showToast("GRN moved to trash.", "success");
    renderCurrentPage();
  } catch (_) {}
};

// 7. ITEMS MASTER
function renderItemRows(items) {
  return items.map(it => `
    <tr>
      <td><code>${escapeHtml(it.sku)}</code></td>
      <td><span class="badge ${it.source === 'zoho_books' ? 'badge-approved' : 'badge-draft'}">${it.source === 'zoho_books' ? 'Zoho Books' : 'Local'}</span></td>
      <td><strong>${escapeHtml(it.name)}</strong><br><small style="color:#64748b;">${escapeHtml(it.description || '')}</small></td>
      <td>${escapeHtml(it.part_number || '-')}</td>
      <td>${escapeHtml(it.hsn_code || '7318')}</td>
      <td>${escapeHtml(it.unit)}</td>
      <td>${formatCurrency(it.default_rate)}</td>
      <td>${it.default_tax_percent}%</td>
      <td>${it.active ? `<button class="btn btn-danger btn-sm" onclick="deleteItemAction(${jsArg(it.id)}, ${jsArg(it.name)})">Delete</button>` : '<span class="badge badge-rejected">Inactive</span>'}</td>
    </tr>
  `).join("");
}

async function renderItems(container) {
  const items = await apiRequest("/api/v1/items?active_only=false&page=1&page_size=100");
  window.managerItemsPage = 1;
  window.managerItemsQuery = "";

  container.innerHTML = `
    <div class="page-header">
      <div style="display:flex;align-items:center;gap:8px;"><input type="text" id="items-search" class="form-input" style="max-width:300px;" placeholder="Search SKU, name, part #..." oninput="searchItems(this.value)">${exportButtons('items')}</div>
      <div style="display:flex;gap:8px;"><button class="btn btn-secondary" onclick="syncItemsFromZoho(this)">Sync from Zoho </button><button class="btn btn-primary" onclick="openAddItemModal()">+ Add New Item</button></div>
    </div>

    <div class="card">
      <div class="table-responsive">
        <table class="table" id="items-table">
          <thead>
            <tr>
              <th>SKU</th>
              <th>Source</th>
              <th>Item Name</th>
              <th>Part Number</th>
              <th>HSN</th>
              <th>Unit</th>
              <th>Default Rate</th>
              <th>GST %</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${renderItemRows(items.items)}
          </tbody>
        </table>
      </div>
      <div id="items-page-controls" style="padding:12px;display:flex;justify-content:space-between;align-items:center;"><span>${items.total.toLocaleString()} items, page 1</span><div style="display:flex;gap:8px;"><button class="btn btn-secondary btn-sm" onclick="changeItemsPage(-1)" disabled>Previous</button><button class="btn btn-secondary btn-sm" onclick="changeItemsPage(1)" ${items.total <= items.page_size ? 'disabled' : ''}>Next</button></div></div>
    </div>
  `;
}

window.deleteItemAction = async function(itemId, itemName) {
  if (!confirm(`Delete item "${itemName}"? It will be deactivated and removed from active lists.`)) return;
  try {
    await apiRequest(`/api/v1/items/${itemId}`, { method: "DELETE" });
    showToast("Item deactivated.", "success");
    renderCurrentPage();
  } catch (_) {}
};

window.syncItemsFromZoho = async function(button) {
  const originalText = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = "Syncing from Zoho Books...";
  }
  try {
    const job = await apiRequest("/api/v1/items/sync-zoho", { method: "POST" });
    if (!job.job_id) throw new Error("The Zoho sync job did not start.");
    let lastProcessed = -1;
    while (true) {
      const status = await apiRequest(`/api/v1/items/sync-zoho/status?job_id=${encodeURIComponent(job.job_id)}`);
      if (button && status.state === "running") {
        button.textContent = `Syncing: ${status.processed || 0} processed, ${status.created || 0} new`;
      }
      if (status.processed !== lastProcessed) {
        lastProcessed = status.processed;
        const items = await apiRequest("/api/v1/items?active_only=false");
        const rows = document.querySelector("#items-table tbody");
        if (rows) {
          rows.innerHTML = renderItemRows(items);
          searchItems(document.getElementById("items-search")?.value || "");
        }
      }
      if (status.state === "complete") {
        showToast(`Zoho Books sync complete: ${status.created} added, ${status.updated} updated (${status.active} active, ${status.inactive} inactive)`, "success");
        break;
      }
      if (status.state === "failed") {
        showToast(status.error || "Zoho Books sync failed.", "error");
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  } catch (error) {
    if (error instanceof TypeError) showToast("Could not reach the Zoho sync service. Check your connection and try again.", "error");
    else if (error?.message === "The Zoho sync job did not start.") showToast(error.message, "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
};

window.syncVendorsFromZoho = async function(button) {
  const original = button.textContent;
  button.disabled = true;
  try {
    const job = await apiRequest("/api/v1/vendors/sync-zoho", {method:"POST"});
    let status;
    do {
      status = await apiRequest(`/api/v1/vendors/sync-zoho/status?job_id=${encodeURIComponent(job.job_id)}`);
      if (status.state === "running") { button.textContent = `Syncing vendors: ${status.processed || 0} processed`; await new Promise(r => setTimeout(r, 1000)); }
    } while (status.state === "running");
    if (status.state === "failed") throw new Error(status.error || "Zoho vendor sync failed");
    showToast(`Zoho vendor sync complete: ${status.created} added, ${status.updated} updated`, "success");
    await renderVendors(document.getElementById("page-container"));
  } catch (error) { showToast(error.message || "Zoho vendor sync failed", "error"); }
  finally { button.disabled = false; button.textContent = original; }
};

// 8. VENDORS MASTER
function renderVendorRows(vendors) {
  if (!vendors.length) {
    return '<tr><td colspan="8" style="text-align:center;color:#64748b;">No vendors found.</td></tr>';
  }
  return vendors.map(v => `
              <tr>
                <td><strong>${escapeHtml(v.name)}</strong></td>
                <td>${escapeHtml(v.contact_person || '-')}</td>
                <td>${escapeHtml(v.email || '-')}</td>
                <td>${escapeHtml(v.phone || '-')}</td>
                <td><code>${escapeHtml(v.gstin || '-')}</code></td>
                <td>${escapeHtml(v.state_code || '27')}</td>
                <td>${escapeHtml(v.default_payment_terms || '30 Days Net')}</td>
                <td>${v.active ? `<button class="btn btn-danger btn-sm" onclick="deleteVendorAction(${jsArg(v.id)}, ${jsArg(v.name)})">Delete</button>` : '<span class="badge badge-rejected">Inactive</span>'}</td>
              </tr>
            `).join("");
}

window.vendorsPage = 1;
window.vendorsQuery = "";
window.changeVendorsPage = async function(delta) {
  const page = Math.max(1, (window.vendorsPage ?? 1) + delta);
  const query = new URLSearchParams({active_only:"false",page:String(page),page_size:"100"});
  if (window.vendorsQuery) query.set("q", window.vendorsQuery);
  const data = await apiRequest(`/api/v1/vendors?${query}`);
  window.vendorsPage = page;
  const body = document.querySelector("#vendors-table tbody");
  if (body) body.innerHTML = renderVendorRows(data.items);
  const controls = document.getElementById("vendors-page-controls");
  if (controls) controls.innerHTML = `<span>${data.total.toLocaleString()} vendors, page ${page}</span><div style="display:flex;gap:8px;"><button class="btn btn-secondary btn-sm" onclick="changeVendorsPage(-1)" ${page<=1?'disabled':''}>Previous</button><button class="btn btn-secondary btn-sm" onclick="changeVendorsPage(1)" ${page*data.page_size>=data.total?'disabled':''}>Next</button></div>`;
};

window.searchVendors = function(term) {
  window.vendorsQuery = term || "";
  window.vendorsPage = 0;
  window.changeVendorsPage(1);
};

async function renderVendors(container) {
  const data = await apiRequest("/api/v1/vendors?active_only=false&page=1&page_size=100");
  window.vendorsPage = 1;
  window.vendorsQuery = "";

  container.innerHTML = `
    <div class="page-header">
      <div style="display:flex;align-items:center;gap:8px;"><input type="text" id="vendors-search" class="form-input" style="max-width:300px;" placeholder="Search name, contact, GSTIN..." oninput="searchVendors(this.value)">${exportButtons('vendors')}</div>
      <div style="display:flex;gap:8px;"><button class="btn btn-secondary" onclick="syncVendorsFromZoho(this)">Sync Vendors from Zoho</button><button class="btn btn-primary" onclick="openAddVendorModal()">+ Add New Vendor</button></div>
    </div>

    <div class="card">
      <div class="table-responsive">
        <table class="table" id="vendors-table">
          <thead>
            <tr>
              <th>Vendor Name</th>
              <th>Contact Person</th>
              <th>Email</th>
              <th>Phone</th>
              <th>GSTIN</th>
              <th>State Code</th>
              <th>Payment Terms</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${renderVendorRows(data.items)}
          </tbody>
        </table>
      </div>
      <div id="vendors-page-controls" style="padding:12px;display:flex;justify-content:space-between;align-items:center;"><span>${data.total.toLocaleString()} vendors, page 1</span><div style="display:flex;gap:8px;"><button class="btn btn-secondary btn-sm" onclick="changeVendorsPage(-1)" disabled>Previous</button><button class="btn btn-secondary btn-sm" onclick="changeVendorsPage(1)" ${data.total <= data.page_size ? 'disabled' : ''}>Next</button></div></div>
    </div>
  `;
}

window.deleteVendorAction = async function(vendorId, vendorName) {
  if (!confirm(`Delete vendor "${vendorName}"? It will be deactivated and removed from active lists.`)) return;
  try {
    await apiRequest(`/api/v1/vendors/${vendorId}`, { method: "DELETE" });
    showToast("Vendor deactivated.", "success");
    renderCurrentPage();
  } catch (_) {}
};

// 9. REPORTS
async function renderReports(container) {
  const pending = await apiRequest("/api/v1/reports/pending-deliveries");

  container.innerHTML = `
    <div class="card">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <h3>Pending Material Deliveries (Open PO Lines)</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <a href="/api/v1/reports/pending-deliveries?format=csv" class="btn btn-secondary btn-sm" download>Export CSV</a>
          <a href="/api/v1/reports/pending-deliveries?format=xlsx" class="btn btn-secondary btn-sm" download>Export Excel</a>
          <a href="/api/v1/reports/pending-deliveries?format=pdf" class="btn btn-secondary btn-sm" download>Export PDF</a>
        </div>
      </div>
      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>PO Number</th>
              <th>Vendor</th>
              <th>Item Description</th>
              <th>Ordered Qty</th>
              <th>Received Qty</th>
              <th>Pending Qty</th>
              <th>Delivery Date</th>
            </tr>
          </thead>
          <tbody>
            ${pending.length === 0 ? '<tr><td colspan="7" style="text-align:center; color:#64748b;">No pending deliveries.</td></tr>' : pending.map(p => `
              <tr>
                <td><strong>${escapeHtml(p.po_number)}</strong></td>
                <td>${escapeHtml(p.vendor_name)}</td>
                <td>${escapeHtml(p.item_name_snapshot)}</td>
                <td>${p.ordered_qty} ${escapeHtml(p.unit)}</td>
                <td>${p.received_qty} ${escapeHtml(p.unit)}</td>
                <td style="color:#b91c1c; font-weight:700;">${p.pending_qty} ${escapeHtml(p.unit)}</td>
                <td>${formatDate(p.delivery_date)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// LORRY RECEIPTS: each LR is linked to its PO and inherits the PO vendor.
async function renderLRs(container) {
  window.lrsPage = window.lrsPage || 1;
  const [lrsData, posData] = await Promise.all([
    apiRequest(`/api/v1/lrs?page=${window.lrsPage}&page_size=50`),
    apiRequest("/api/v1/purchase-orders?status=approved,sent,part_received,received,closed&page=1&page_size=500")
  ]);
  if (lrsData.items.length === 0 && lrsData.page > 1) { window.lrsPage = lrsData.page - 1; return renderLRs(container); }
  const lrs = lrsData.items;
  const pos = (posData.items || posData || []).filter(po => ['approved','sent','part_received','received','closed'].includes(po.status));
  const eligible = pos;
  container.innerHTML = `
    <div class="page-header">
      <div>${exportButtons('lrs')}</div>
      <button class="btn btn-primary" onclick="openNewLRModal()">+ Attach LR to PO</button>
    </div>
    <div class="card"><div class="table-responsive"><table class="table"><thead><tr>
      <th>LR Number / Date</th><th>Purchase Order</th><th>Vendor</th><th>Transporter / Contact</th><th>Payment</th><th>Actions</th>
    </tr></thead><tbody>
      ${lrs.length ? lrs.map(lr => `<tr>
        <td><strong>${escapeHtml(lr.number)}</strong><br>${formatDate(lr.lr_date)}</td>
        <td><strong>${escapeHtml(lr.po_number)}</strong></td><td>${escapeHtml(lr.vendor_name)}</td>
        <td>${escapeHtml(lr.transporter_name || '-')}<br>${escapeHtml(lr.transporter_contact || '-')}</td>
        <td><span style="text-transform:capitalize;">${escapeHtml(lr.payment_status)}</span><br>${formatCurrency(lr.payment_amount || 0)}${lr.payment_date ? ` ,  ${formatDate(lr.payment_date)}` : ''}</td>
        <td>${lr.document_filename ? `<a class="btn btn-secondary btn-sm" href="/api/v1/lrs/${lr.id}/document">Open LR</a>` : ''} <button class="btn btn-danger btn-sm" onclick="deleteLRAction(${jsArg(lr.id)}, ${jsArg(lr.number)})">Delete</button></td>
      </tr>`).join('') : '<tr><td colspan="6" style="text-align:center;color:#64748b;">No LRs recorded. Attach an LR to an authorized PO to start tracking.</td></tr>'}
    </tbody></table></div>${renderPager(lrsData.page, lrsData.page_size, lrsData.total, "changeLRsPage")}</div>`;
  window.eligibleLRPOs = eligible;
}

window.changeLRsPage = function(delta) {
  window.lrsPage = Math.max(1, (window.lrsPage || 1) + delta);
  renderCurrentPage();
};

window.openNewLRModal = function() {
  const pos = window.eligibleLRPOs || [];
  if (!pos.length) { showToast('There are no authorized POs available for LR attachment.', 'info'); return; }
  openModal('Attach Transport LR to Purchase Order', `<form id="new-lr-form">
    <div class="form-group"><label class="form-label">Purchase Order *</label><select id="lr-po" class="form-select" required><option value="">Select PO</option>${pos.map(po => `<option value="${escapeHtml(po.id)}">${escapeHtml(po.number)} - ${escapeHtml(po.vendor_name)}</option>`).join('')}</select></div>
    <div class="form-grid-2"><div class="form-group"><label class="form-label">LR Number *</label><input id="lr-number" class="form-input" required maxlength="80"></div><div class="form-group"><label class="form-label">LR Date</label><input id="lr-date" type="date" class="form-input"></div></div>
    <div class="form-grid-2"><div class="form-group"><label class="form-label">Transporter</label><input id="lr-transporter" class="form-input"></div><div class="form-group"><label class="form-label">Transporter Contact</label><input id="lr-contact" class="form-input" placeholder="Phone / email"></div></div>
    <div class="form-group"><label class="form-label">Transport Document (PDF/JPEG/PNG, max 10 MB)</label><input id="lr-file" type="file" class="form-input" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"></div>
    <div class="form-group"><label class="form-label">Notes</label><textarea id="lr-notes" class="form-input" rows="2"></textarea></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;"><button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary">Attach LR</button></div></form>`);
  document.getElementById('new-lr-form').addEventListener('submit', async e => {
    e.preventDefault();
    try { const lr=await apiRequest('/api/v1/lrs', {method:'POST', body:JSON.stringify({purchase_order_id:document.getElementById('lr-po').value,number:document.getElementById('lr-number').value,lr_date:document.getElementById('lr-date').value || null,transporter_name:document.getElementById('lr-transporter').value || null,transporter_contact:document.getElementById('lr-contact').value || null,notes:document.getElementById('lr-notes').value || null})}); const file=document.getElementById('lr-file').files[0]; if(file){const data=new FormData();data.append('file',file);await apiRequest(`/api/v1/lrs/${lr.id}/document`,{method:'POST',body:data});} showToast('LR attached to PO.', 'success'); closeModal(); renderCurrentPage(); } catch(err) {}
  });
};

window.deleteLRAction = async function(lrId, lrNumber) {
  if (!confirm(`Delete LR ${lrNumber}? It will be moved to Trash for 15 days.`)) return;
  try {
    await apiRequest(`/api/v1/lrs/${lrId}`, { method: "DELETE" });
    showToast("LR moved to trash.", "success");
    renderCurrentPage();
  } catch (_) {}
};

// 10. TEAM & ACCESS
async function renderTeam(container) {
  const users = await apiRequest("/api/v1/users");

  container.innerHTML = `
    <div class="page-header">
      <div></div>
      <button class="btn btn-primary" onclick="openInviteUserModal()">+ Add New User</button>
    </div>

    <div class="card">
      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>Full Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Department</th>
              <th>Procure Flag</th>
              <th>Receive Flag</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${users.map(u => `
              <tr>
                <td><strong>${escapeHtml(u.full_name)}</strong></td>
                <td>${escapeHtml(u.email)}</td>
                <td><span style="font-weight:600; text-transform:capitalize;">${escapeHtml(u.role)}</span></td>
                <td>${escapeHtml(u.department_name || '-')}</td>
                <td>${u.can_procure ? 'Yes' : '-'}</td>
                <td>${u.can_receive ? 'Yes' : '-'}</td>
                <td>${renderStatusBadge(u.status)}</td>
                <td>
                  ${u.status === 'active' ? `
                    <button class="btn btn-danger btn-sm" onclick="deactivateUserAction(${jsArg(u.id)}, ${jsArg(u.full_name)})">Deactivate</button>
                  ` : `
                    <button class="btn btn-primary btn-sm" onclick="reactivateUserAction(${jsArg(u.id)})">Reactivate</button>
                  `}
                  ${u.id !== currentUser.id ? `<button class="btn btn-danger btn-sm" onclick="deleteUserAction(${jsArg(u.id)}, ${jsArg(u.full_name)})">Delete</button>` : ''}
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// 11. SETTINGS
async function renderSettings(container) {
  const [settings, depts] = await Promise.all([
    apiRequest("/api/v1/settings"),
    apiRequest("/api/v1/departments")
  ]);

  container.innerHTML = `
    <!-- Top Row: My Profile & Password Change -->
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:20px; margin-bottom:20px;">
      <div class="card">
        <h3 style="margin-bottom:14px;">My Profile Details</h3>
        <form id="profile-form">
          <div class="form-group">
            <label class="form-label">Full Name</label>
            <input type="text" id="my_full_name" class="form-input" value="${escapeHtml(currentUser.full_name || '')}" placeholder="Your Full Name" required>
          </div>
          <div class="form-group">
            <label class="form-label">Work Email</label>
            <input type="email" class="form-input" value="${escapeHtml(currentUser.email || '')}" disabled style="background:#f1f5f9; cursor:not-allowed;">
            <small style="color:#64748b;">Primary system login email.</small>
          </div>
          <div class="form-group">
            <label class="form-label">Phone Number</label>
            <input type="text" id="my_phone" class="form-input" placeholder="+91 98200 00000" value="${escapeHtml(currentUser.phone || '')}">
          </div>
          <div class="form-group">
            <label class="form-label">Assigned Department / Role</label>
            <input type="text" class="form-input" value="${escapeHtml(currentUser.department_name || 'Administration')} - Manager" disabled style="background:#f1f5f9; cursor:not-allowed;">
          </div>
          <button type="submit" class="btn btn-primary">Save Profile Details</button>
        </form>
      </div>

      <div class="card">
        <h3 style="margin-bottom:14px;">Change Account Password</h3>
        <form id="password-form">
          <div class="form-group">
            <label class="form-label">Current Password</label>
            <input type="password" id="current_password" class="form-input" placeholder="********" autocomplete="current-password" required>
            <button type="button" class="btn btn-secondary btn-sm" onclick="const p=document.getElementById('current_password'); p.type=p.type==='password'?'text':'password'; this.textContent=p.type==='password'?'Show password':'Hide password';">Show password</button>
            <small style="color:#64748b;">Enter your current initial/bootstrap password.</small>
          </div>
          <div class="form-group">
            <label class="form-label">New Password</label>
            <input type="password" id="new_password" class="form-input" placeholder="At least 8 characters" autocomplete="new-password" minlength="8" required>
            <button type="button" class="btn btn-secondary btn-sm" onclick="const p=document.getElementById('new_password'); p.type=p.type==='password'?'text':'password'; this.textContent=p.type==='password'?'Show password':'Hide password';">Show password</button>
          </div>
          <div class="form-group">
            <label class="form-label">Confirm New Password</label>
            <input type="password" id="confirm_password" class="form-input" placeholder="Confirm new password" autocomplete="new-password" minlength="8" required>
            <button type="button" class="btn btn-secondary btn-sm" onclick="const p=document.getElementById('confirm_password'); p.type=p.type==='password'?'text':'password'; this.textContent=p.type==='password'?'Show password':'Hide password';">Show password</button>
          </div>
          <button type="submit" class="btn btn-primary">Update Password</button>
        </form>
      </div>
    </div>

    <div class="card" style="margin-bottom:20px;">
      <h3 style="margin-bottom:8px;">Zoho Books</h3>
      <p style="color:#64748b;margin-bottom:14px;">Zoho is the master item catalogue. Connect it before syncing items.</p>
      <a class="btn btn-secondary" href="/api/v1/auth/zoho/login">Connect / Reconnect Zoho</a>
    </div>

    <!-- Bottom Row: Company Settings & Departments -->
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:20px;">
      <div class="card">
        <h3 style="margin-bottom:14px;">Procurement Rules & Company Details</h3>
        <form id="settings-form">
          <div class="form-group">
            <label class="form-label">GRN Over-receipt Tolerance (%)</label>
            <input type="number" id="grn_tolerance_percent" class="form-input" value="${escapeHtml(settings.grn_tolerance_percent || 0.0)}" step="0.1" min="0" max="100">
            <small style="color:#64748b;">Default 0.0%: Strictly prevents receiving more than PO quantity.</small>
          </div>
          <div class="form-group">
            <label class="form-label">Company Name on Documents</label>
            <input type="text" id="company_name" class="form-input" value="${escapeHtml(settings.company_name || 'Industrial Bolt Centre')}">
          </div>
          <div class="form-group">
            <label class="form-label">Company GSTIN</label>
            <input type="text" id="company_gstin" class="form-input" value="${escapeHtml(settings.company_gstin || '27AAACI9999M1Z5')}">
          </div>
          <button type="submit" class="btn btn-secondary">Save Company Settings</button>
        </form>
      </div>

      <div class="card">
        <h3 style="margin-bottom:14px;">Active Departments</h3>
        <div style="display:flex; flex-direction:column; gap:8px;">
          ${depts.map(d => `
            <div style="display:flex; justify-content:space-between; padding:8px 12px; background:#f8fafc; border-radius:6px; border:1px solid #e2e8f0;">
              <strong>${escapeHtml(d.name)}</strong>
              <code>${escapeHtml(d.code)}</code>
            </div>
          `).join("")}
        </div>
      </div>
    </div>
  `;

  document.getElementById("profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const full_name = document.getElementById("my_full_name").value.trim();
    const phone = document.getElementById("my_phone").value.trim();
    try {
      await apiRequest("/api/v1/auth/me", {
        method: "PATCH",
        body: JSON.stringify({ full_name, phone })
      });
      currentUser.full_name = full_name;
      currentUser.phone = phone;
      document.getElementById("header-user-name").textContent = full_name;
      showToast("Profile details updated successfully", "success");
    } catch (_) {}
  });

  document.getElementById("password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const current_password = document.getElementById("current_password").value;
    const new_password = document.getElementById("new_password").value;
    const confirm_password = document.getElementById("confirm_password").value;

    if (new_password !== confirm_password) {
      showToast("New passwords do not match", "error");
      return;
    }
    try {
      await apiRequest("/api/v1/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ current_password, new_password })
      });
      document.getElementById("password-form").reset();
      showToast("Password changed successfully", "success");
    } catch (_) {}
  });

  document.getElementById("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      grn_tolerance_percent: document.getElementById("grn_tolerance_percent").value,
      company_name: document.getElementById("company_name").value,
      company_gstin: document.getElementById("company_gstin").value,
    };
    await apiRequest("/api/v1/settings", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    showToast("Settings updated successfully", "success");
  });
}

// 12. AUDIT TRAIL
async function renderAudit(container) {
  window.auditPage = window.auditPage || 1;
  const auditData = await apiRequest(`/api/v1/audit?page=${window.auditPage}&page_size=50`);
  const logs = auditData.items || auditData;

  container.innerHTML = `
    <div class="card">
      <div class="table-responsive">
        <table class="table">
          <thead>
            <tr>
              <th>Timestamp</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Entity</th>
              <th>Entity ID</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            ${logs.map(l => `
              <tr>
                <td>${formatDateTime(l.occurred_at)}</td>
                <td><strong>${escapeHtml(l.actor_email || 'System')}</strong></td>
                <td><code>${escapeHtml(l.action)}</code></td>
                <td>${escapeHtml(l.entity_type)}</td>
                <td><code>${escapeHtml(l.entity_id)}</code></td>
                <td>${escapeHtml(l.ip || '-')}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      ${renderPager(auditData.page, auditData.page_size, auditData.total, "changeAuditPage")}
    </div>
  `;
}

window.changeAuditPage = function(delta) {
  window.auditPage = Math.max(1, (window.auditPage || 1) + delta);
  renderCurrentPage();
};

// --- Modals and Actions ---

window.viewPRDetail = async function(prId) {
  const pr = await apiRequest(`/api/v1/requisitions/${prId}`);
  openModal(`Requisition ${pr.number}`, `
    <div style="margin-bottom:16px;">
      <div style="display:flex; justify-content:space-between;">
        <div><strong>Department:</strong> ${escapeHtml(pr.department_name)}</div>
        <div><strong>Status:</strong> ${renderStatusBadge(pr.status)}</div>
      </div>
      <div style="margin-top:6px;"><strong>Requester:</strong> ${escapeHtml(pr.requester_name)}</div>
      <div style="margin-top:6px;"><strong>Vendor:</strong> ${escapeHtml(pr.vendor_name || '-')}</div>
      <div style="margin-top:6px;"><strong>Required By:</strong> ${formatDate(pr.required_by)}</div>
      <div style="margin-top:6px;"><strong>Purpose:</strong> ${escapeHtml(pr.purpose)}</div>
      ${pr.decision_note ? `<div style="margin-top:6px; color:#b91c1c;"><strong>Decision Note:</strong> ${escapeHtml(pr.decision_note)}</div>` : ''}
    </div>

    <h4>Line Items</h4>
    <div class="table-responsive" style="margin-top:8px;">
      <table class="table">
        <thead>
          <tr>
            <th>Item</th>
            <th>Part #</th>
            <th>Qty</th>
            <th>Unit</th>
            <th>Procure Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${pr.lines.map(l => `
            <tr>
              <td><strong>${escapeHtml(l.item_name_snapshot)}</strong></td>
              <td>${escapeHtml(l.part_number || '-')}</td>
              <td>${l.quantity}</td>
              <td>${escapeHtml(l.unit)}</td>
              <td>${renderStatusBadge(l.procure_status)}</td>
              <td>${['draft','rejected'].includes(pr.status) ? `<button class="btn btn-danger btn-sm" onclick="deletePRLine(${jsArg(pr.id)}, ${jsArg(l.id)}, ${jsArg(l.item_name_snapshot)})">Delete</button>` : '-'}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `);
};

window.deletePRLine = async function(prId, lineId, itemName) {
  if (!confirm(`Delete line item "${itemName}" from this requisition?`)) return;
  try {
    await apiRequest(`/api/v1/requisitions/${prId}/lines/${lineId}`, { method: "DELETE" });
    showToast("Line item deleted.", "success");
    await viewPRDetail(prId);
    renderCurrentPage();
  } catch (_) {}
};

window.deletePRAction = async function(prId, prNumber) {
  if (!confirm(`Delete requisition ${prNumber}? This cannot be undone.`)) return;
  try {
    await apiRequest(`/api/v1/requisitions/${prId}`, { method: "DELETE" });
    showToast("Requisition deleted.", "success");
    renderCurrentPage();
  } catch (_) {}
};

window.approvePRModal = function(prId, prNumber) {
  openModal(`Approve PR ${prNumber}`, `
    <p>Are you sure you want to approve this purchase requisition?</p>
    <div class="form-group" style="margin-top:14px;">
      <label class="form-label">Approval Note (Optional)</label>
      <input type="text" id="pr-approve-note" class="form-input" placeholder="Approved for RFQ / procurement">
    </div>
    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
      <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn btn-primary" onclick="confirmApprovePR('${prId}')">Approve PR</button>
    </div>
  `);
};

window.confirmApprovePR = async function(prId) {
  const note = document.getElementById("pr-approve-note").value;
  try {
    await apiRequest(`/api/v1/requisitions/${prId}/approve`, {
      method: "POST",
      body: JSON.stringify({ note })
    });
    showToast("Requisition approved!", "success");
    closeModal();
    renderCurrentPage();
  } catch (err) {
    // Toast handled
  }
};

window.rejectPRModal = function(prId, prNumber) {
  openModal(`Reject PR ${prNumber}`, `
    <p>Please provide a mandatory reason for rejecting this requisition:</p>
    <div class="form-group" style="margin-top:14px;">
      <label class="form-label">Rejection Reason *</label>
      <textarea id="pr-reject-note" class="form-textarea" rows="3" required placeholder="Specify why this requisition cannot be approved..."></textarea>
    </div>
    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
      <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn btn-danger" onclick="confirmRejectPR('${prId}')">Reject PR</button>
    </div>
  `);
};

window.confirmRejectPR = async function(prId) {
  const note = document.getElementById("pr-reject-note").value;
  if (!note.trim()) {
    showToast("Rejection reason is required", "error");
    return;
  }
  try {
    await apiRequest(`/api/v1/requisitions/${prId}/reject`, {
      method: "POST",
      body: JSON.stringify({ note })
    });
    showToast("Requisition rejected", "info");
    closeModal();
    renderCurrentPage();
  } catch (err) {
    // Toast handled
  }
};

// 13. TRASH / DELETED ITEMS
async function renderTrash(container) {
  const data = await apiRequest("/api/v1/trash");
  const actionBtn = (type, id) => `<button class="btn btn-secondary btn-sm" onclick="restoreTrashItem(${jsArg(type)}, ${jsArg(id)})">Restore</button>`;
  container.innerHTML = `
    <div class="page-header">
      <div><p style="margin:0;color:#64748b;">Deleted documents are kept for ${data.retention_days || 15} days, then permanently removed.</p></div>
      ${currentUser.role === 'manager' ? `<button class="btn btn-danger" onclick="purgeTrash()">Purge Expired Now</button>` : ''}
    </div>
    <div class="card" style="margin-bottom:16px;">
      <h4>Requisitions</h4>
      <div class="table-responsive"><table class="table"><thead><tr><th>Number</th><th>Purpose</th><th>Status</th><th>Deleted At</th><th>Action</th></tr></thead><tbody>
        ${data.requisitions.length ? data.requisitions.map(r=>`<tr><td><strong>${escapeHtml(r.number)}</strong></td><td>${escapeHtml(r.purpose)}</td><td>${renderStatusBadge(r.status)}</td><td>${formatDate(r.deleted_at)}</td><td>${actionBtn('requisition', r.id)}</td></tr>`).join('') : '<tr><td colspan="5" style="text-align:center;color:#64748b;">No deleted requisitions.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="card" style="margin-bottom:16px;">
      <h4>Enquiries</h4>
      <div class="table-responsive"><table class="table"><thead><tr><th>Number</th><th>Subject</th><th>Status</th><th>Deleted At</th><th>Action</th></tr></thead><tbody>
        ${data.enquiries.length ? data.enquiries.map(e=>`<tr><td><strong>${escapeHtml(e.number)}</strong></td><td>${escapeHtml(e.subject)}</td><td>${renderStatusBadge(e.status)}</td><td>${formatDate(e.deleted_at)}</td><td>${actionBtn('enquiry', e.id)}</td></tr>`).join('') : '<tr><td colspan="5" style="text-align:center;color:#64748b;">No deleted enquiries.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="card">
      <h4>Purchase Orders</h4>
      <div class="table-responsive"><table class="table"><thead><tr><th>Number</th><th>Status</th><th>Order Date</th><th>Deleted At</th><th>Action</th></tr></thead><tbody>
        ${data.purchase_orders.length ? data.purchase_orders.map(p=>`<tr><td><strong>${escapeHtml(p.number)}</strong></td><td>${renderStatusBadge(p.status)}</td><td>${formatDate(p.order_date)}</td><td>${formatDate(p.deleted_at)}</td><td>${actionBtn('purchase_order', p.id)}</td></tr>`).join('') : '<tr><td colspan="5" style="text-align:center;color:#64748b;">No deleted purchase orders.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="card" style="margin-bottom:16px;">
      <h4>Goods Receipt Notes</h4>
      <div class="table-responsive"><table class="table"><thead><tr><th>Number</th><th>Status</th><th>Received Date</th><th>Deleted At</th><th>Action</th></tr></thead><tbody>
        ${(data.grns||[]).length ? data.grns.map(g=>`<tr><td><strong>${escapeHtml(g.number)}</strong></td><td>${renderStatusBadge(g.status)}</td><td>${formatDate(g.received_date)}</td><td>${formatDate(g.deleted_at)}</td><td>${actionBtn('grn', g.id)}</td></tr>`).join('') : '<tr><td colspan="5" style="text-align:center;color:#64748b;">No deleted GRNs.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="card">
      <h4>Lorry Receipts</h4>
      <div class="table-responsive"><table class="table"><thead><tr><th>Number</th><th>Payment</th><th>LR Date</th><th>Deleted At</th><th>Action</th></tr></thead><tbody>
        ${(data.lrs||[]).length ? data.lrs.map(lr=>`<tr><td><strong>${escapeHtml(lr.number)}</strong></td><td>${escapeHtml(lr.payment_status)}</td><td>${formatDate(lr.lr_date)}</td><td>${formatDate(lr.deleted_at)}</td><td>${actionBtn('lr', lr.id)}</td></tr>`).join('') : '<tr><td colspan="5" style="text-align:center;color:#64748b;">No deleted LRs.</td></tr>'}
      </tbody></table></div>
    </div>`;
}

window.restoreTrashItem = async function(docType, docId) {
  try {
    await apiRequest(`/api/v1/trash/${docType}/${docId}/restore`, { method: "POST" });
    showToast("Document restored.", "success");
    renderCurrentPage();
  } catch (_) {}
};

window.purgeTrash = async function() {
  if (!confirm("Permanently delete all trashed documents older than 15 days?")) return;
  try {
    await apiRequest("/api/v1/trash/purge", { method: "POST" });
    showToast("Expired trash purged.", "success");
    renderCurrentPage();
  } catch (_) {}
};

// CREATE PR MODAL (Manager Portal)
let mgrPRRowCounter = 0;

window.openCreatePRModal = async function() {
  const depts = await apiRequest("/api/v1/departments");
  window.mgrPRItemsMaster = [];

  const nextWeek = new Date();
  nextWeek.setDate(nextWeek.getDate() + 7);
  const defaultDate = nextWeek.toISOString().split("T")[0];

  openModal("Raise Purchase Requisition", `
    <form id="mgr-create-pr-form">
      <div class="form-grid-3">
        <div class="form-group">
          <label class="form-label">Department *</label>
          <select id="mgr-pr-dept" class="form-select" required>
            ${depts.map(d => `<option value="${escapeHtml(d.id)}" ${d.id === currentUser.department_id ? 'selected' : ''}>${escapeHtml(d.name)}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Required By Date *</label>
          <input type="date" id="mgr-pr-required-by" class="form-input" value="${defaultDate}" required>
        </div>
        <div class="form-group">
          <label class="form-label">Priority</label>
          <select id="mgr-pr-priority" class="form-select">
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
            <option value="low">Low</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Preferred Vendor (optional)</label>
          <div style="position:relative;">
            <input type="search" id="mgr-pr-vendor-input" class="form-input" style="padding-right:36px;" placeholder="Type to search vendors..." onfocus="openMgrPRVendorMenu(this)" oninput="searchMgrPRVendorMenu(this)" autocomplete="off">
            <div id="mgr-pr-vendor-menu" hidden style="position:absolute;z-index:20;top:100%;left:0;right:0;max-height:240px;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:6px;box-shadow:0 8px 20px #0002;"></div>
          </div>
          <input type="hidden" id="mgr-pr-vendor" value="">
        </div>
      </div>

      <div class="form-group">
        <label class="form-label">Business Purpose / Reason</label>
        <input type="text" id="mgr-pr-purpose" class="form-input" placeholder="e.g. Monthly fastener replenishment / Machine maintenance">
      </div>

      <div style="display:flex; justify-content:space-between; align-items:center; margin: 14px 0 8px;">
        <h4 style="margin:0;">Requested Items</h4>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="addMgrPRLineRow()">+ Catalogue Item</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="addCustomMgrPRLineRow()">+ Custom Item</button>
        </div>
      </div>

      <div id="mgr-pr-lines-container"></div>

      <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="button" class="btn btn-secondary" onclick="saveMgrPR(false)">Save Draft</button>
        <button type="button" class="btn btn-primary" onclick="saveMgrPR(true)">Submit Requisition</button>
      </div>
    </form>
  `);
  addMgrPRLineRow();
};

window.addMgrPRLineRow = function() {
  const container = document.getElementById("mgr-pr-lines-container");
  const rowId = "mgr-pr-row-" + (++mgrPRRowCounter);
  const div = document.createElement("div");
  div.className = "mgr-pr-line-row";
  div.id = rowId;
  div.style.cssText = "display:grid; grid-template-columns: 2.5fr 1fr 1fr 1.5fr auto; gap:8px; align-items:end; margin-bottom:8px; padding:8px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px;";
  div.innerHTML = `
    <div>
      <label class="form-label" style="font-size:10px;">Catalogue Item</label>
      <div style="position:relative;">
        <input type="search" class="form-input mgr-pr-catalogue-input" style="padding-right:36px;" placeholder="Select an item..." onfocus="openMgrPRCatalogue(this, '${rowId}')" oninput="searchMgrPRCatalogue(this, '${rowId}')" autocomplete="off">
        <button type="button" aria-label="Show item list" onclick="toggleMgrPRCatalogue('${rowId}')" style="position:absolute;right:3px;top:3px;height:30px;width:30px;border:0;background:transparent;cursor:pointer;font-size:16px;color:#475569;">&#9662;</button>
        <div class="mgr-pr-catalogue-menu" hidden style="position:absolute;z-index:20;top:100%;left:0;right:0;max-height:240px;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:6px;box-shadow:0 8px 20px #0002;"></div>
      </div>
      <input type="hidden" class="mgr-pr-item" value="">
      <input type="text" class="form-input mgr-pr-name" style="margin-top:4px;" placeholder="Item name" required>
      <input type="hidden" class="mgr-pr-part" value="">
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Quantity *</label>
      <input type="number" class="form-input mgr-pr-qty" value="10" min="0.01" step="0.01" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Unit *</label>
      <input type="text" class="form-input mgr-pr-unit" value="Nos" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Notes / Specs</label>
      <input type="text" class="form-input mgr-pr-notes" placeholder="Optional specs">
    </div>
    <div>
      <button type="button" class="btn btn-danger btn-sm" onclick="document.getElementById('${rowId}').remove()">Remove</button>
    </div>
  `;
  container.appendChild(div);
};

window.addCustomMgrPRLineRow = function() {
  const container = document.getElementById("mgr-pr-lines-container");
  const rowId = "mgr-pr-row-" + (++mgrPRRowCounter);
  const div = document.createElement("div");
  div.className = "mgr-pr-line-row";
  div.id = rowId;
  div.style.cssText = "display:grid; grid-template-columns: 2.5fr 1fr 1fr 1.5fr auto; gap:8px; align-items:end; margin-bottom:8px; padding:8px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px;";
  div.innerHTML = `
    <div>
      <label class="form-label" style="font-size:10px; color:var(--color-primary);">Custom Non-Catalogue Item *</label>
      <input type="text" class="form-input mgr-pr-name" placeholder="Describe item needed" required>
      <input type="hidden" class="mgr-pr-item" value="">
      <input type="hidden" class="mgr-pr-part" value="">
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Quantity *</label>
      <input type="number" class="form-input mgr-pr-qty" value="10" min="0.01" step="0.01" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Unit *</label>
      <input type="text" class="form-input mgr-pr-unit" value="Nos" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Specifications</label>
      <input type="text" class="form-input mgr-pr-notes" placeholder="Brand, dimensions, grade">
    </div>
    <div>
      <button type="button" class="btn btn-danger btn-sm" onclick="document.getElementById('${rowId}').remove()">Remove</button>
    </div>
  `;
  container.appendChild(div);
};

window.onMgrPRItemSelect = function(selectEl, rowId) {
  const row = document.getElementById(rowId);
  const selected = selectEl.options[selectEl.selectedIndex];
  if (selected.value) {
    row.querySelector(".mgr-pr-name").value = selected.dataset.name;
    row.querySelector(".mgr-pr-part").value = selected.dataset.part;
    row.querySelector(".mgr-pr-unit").value = selected.dataset.unit;
  }
};

window.openMgrPRCatalogue = function(input, rowId) {
  const row = document.getElementById(rowId);
  const menu = row?.querySelector(".mgr-pr-catalogue-menu");
  if (!menu) return;
  menu.hidden = false;
  if (row._catalogueQuery !== input.value.trim()) loadMgrPRCatalogue(row, input.value.trim(), true);
};

window.toggleMgrPRCatalogue = function(rowId) {
  const row = document.getElementById(rowId);
  const input = row?.querySelector(".mgr-pr-catalogue-input");
  const menu = row?.querySelector(".mgr-pr-catalogue-menu");
  if (!row || !input || !menu) return;
  if (menu.hidden) { input.focus(); menu.hidden = false; openMgrPRCatalogue(input, rowId); } else menu.hidden = true;
};

async function loadMgrPRCatalogue(row, query, reset) {
  if (reset) { row._catalogueQuery = query; row._cataloguePage = 0; row._catalogueMatches = []; row._catalogueRequestId = (row._catalogueRequestId || 0) + 1; }
  if (!reset && row._catalogueLoading) return;
  const requestId = row._catalogueRequestId;
  const menu = row.querySelector(".mgr-pr-catalogue-menu");
  row._catalogueLoading = true;
  if (reset) menu.innerHTML = '<div style="padding:10px;color:#64748b;font-size:12px;">Loading items...</div>';
  try {
    const page = row._cataloguePage + 1;
    const params = new URLSearchParams({page:String(page),page_size:"50",active_only:"true",fast:"true"});
    if (query) params.set("q", query);
    const result = await apiRequest(`/api/v1/items?${params}`);
    if (requestId !== row._catalogueRequestId) return;
    row._cataloguePage = page; row._catalogueHasMore = result.has_more; row._catalogueMatches.push(...result.items);
    menu.innerHTML = row._catalogueMatches.map((item,index) => `<button type="button" data-item-index="${index}" style="display:block;width:100%;text-align:left;padding:9px 10px;border:0;border-bottom:1px solid #f1f5f9;background:#fff;cursor:pointer;"><strong>${escapeHtml(item.name)}</strong><span style="color:#64748b;"> (${escapeHtml(item.sku)})</span></button>`).join("") || '<div style="padding:10px;color:#64748b;font-size:12px;">No matching items.</div>';
    if (row._catalogueHasMore) menu.insertAdjacentHTML("beforeend", '<div style="padding:8px;text-align:center;color:#64748b;font-size:12px;">Scroll for more items</div>');
    menu.querySelectorAll("[data-item-index]").forEach(button => button.addEventListener("mousedown", event => { event.preventDefault(); selectMgrPRCatalogueItem(row.id, Number(button.dataset.itemIndex)); }));
    menu.onscroll = () => { if (!row._catalogueLoading && row._catalogueHasMore && menu.scrollTop + menu.clientHeight >= menu.scrollHeight - 40) loadMgrPRCatalogue(row,row._catalogueQuery,false); };
  } catch (_) { if (requestId === row._catalogueRequestId && reset) menu.innerHTML = '<div style="padding:10px;color:#b91c1c;font-size:12px;">Could not load catalogue items.</div>'; }
  finally { if (requestId === row._catalogueRequestId) row._catalogueLoading = false; }
}

window.selectMgrPRCatalogueItem = function(rowId, index) {
  const row = document.getElementById(rowId);
  const item = row?._catalogueMatches?.[index];
  if (!item) return;
  row.querySelector(".mgr-pr-catalogue-input").value = `${item.name} (${item.sku})`;
  row.querySelector(".mgr-pr-item").value = item.id;
  row.querySelector(".mgr-pr-name").value = item.name;
  row.querySelector(".mgr-pr-part").value = item.part_number || "";
  row.querySelector(".mgr-pr-unit").value = item.unit || "Nos";
  row.querySelector(".mgr-pr-catalogue-menu").hidden = true;
};

window.searchMgrPRCatalogue = function(input, rowId) {
  const row = document.getElementById(rowId);
  if (!row) return;
  row.querySelector(".mgr-pr-item").value = "";
  const query = input.value.trim();
  const menu = row.querySelector(".mgr-pr-catalogue-menu");
  menu.hidden = false;
  clearTimeout(row._catalogueTimer);
  row._catalogueTimer = setTimeout(() => loadMgrPRCatalogue(row, query, true), 90);
};

let mgrPRVendorMatches = [];

window.openMgrPRVendorMenu = function(input) {
  const menu = document.getElementById("mgr-pr-vendor-menu");
  if (!menu) return;
  menu.hidden = false;
  if (menu.innerHTML === "") loadMgrPRVendors(input.value.trim());
};

window.searchMgrPRVendorMenu = function(input) {
  document.getElementById("mgr-pr-vendor").value = "";
  const menu = document.getElementById("mgr-pr-vendor-menu");
  if (!menu) return;
  menu.hidden = false;
  clearTimeout(input._vendorTimer);
  input._vendorTimer = setTimeout(() => loadMgrPRVendors(input.value.trim()), 90);
};

async function loadMgrPRVendors(query) {
  const menu = document.getElementById("mgr-pr-vendor-menu");
  if (!menu) return;
  menu.innerHTML = '<div style="padding:10px;color:#64748b;font-size:12px;">Loading vendors...</div>';
  try {
    const params = new URLSearchParams({page:"1",page_size:"50"});
    if (query) params.set("q", query);
    const data = await apiRequest(`/api/v1/vendors?${params}`);
    mgrPRVendorMatches = data.items || [];
    menu.innerHTML = mgrPRVendorMatches.map((v, index) => `<button type="button" data-vendor-index="${index}" style="display:block;width:100%;text-align:left;padding:9px 10px;border:0;border-bottom:1px solid #f1f5f9;background:#fff;cursor:pointer;"><strong>${escapeHtml(v.name)}</strong><span style="color:#64748b;">${v.gstin ? ` (${escapeHtml(v.gstin)})` : ""}</span></button>`).join("") || '<div style="padding:10px;color:#64748b;font-size:12px;">No matching vendors.</div>';
    menu.querySelectorAll("[data-vendor-index]").forEach(button => button.addEventListener("mousedown", event => { event.preventDefault(); selectMgrPRVendor(Number(button.dataset.vendorIndex)); }));
  } catch (_) {
    menu.innerHTML = '<div style="padding:10px;color:#b91c1c;font-size:12px;">Could not load vendors.</div>';
  }
}

window.selectMgrPRVendor = function(index) {
  const v = mgrPRVendorMatches[index];
  const menu = document.getElementById("mgr-pr-vendor-menu");
  const input = document.getElementById("mgr-pr-vendor-input");
  if (!v || !menu || !input) return;
  input.value = v.name;
  document.getElementById("mgr-pr-vendor").value = v.id;
  menu.hidden = true;
};

window.filterVendorCheckboxes = function(listId, term) {
  const list = document.getElementById(listId);
  if (!list) return;
  const q = (term || "").trim().toLowerCase();
  list.querySelectorAll("label").forEach(label => {
    label.style.display = !q || label.textContent.toLowerCase().includes(q) ? "flex" : "none";
  });
};

window.saveMgrPR = async function(submitImmediately) {
  const department_id = document.getElementById("mgr-pr-dept").value;
  const required_by = document.getElementById("mgr-pr-required-by").value;
  const priority = document.getElementById("mgr-pr-priority").value;
  const vendor_id = document.getElementById("mgr-pr-vendor")?.value || null;
  const purpose = document.getElementById("mgr-pr-purpose").value.trim();
  const approval_required = false;

  if (!required_by) {
    showToast("Please select a required by date", "error");
    return;
  }

  const lines = [];
  document.querySelectorAll(".mgr-pr-line-row").forEach(r => {
    const item_id = r.querySelector(".mgr-pr-item").value || null;
    const item_name = r.querySelector(".mgr-pr-name").value.trim();
    const part_number = r.querySelector(".mgr-pr-part").value || null;
    const quantity = parseFloat(r.querySelector(".mgr-pr-qty").value) || 0;
    const unit = r.querySelector(".mgr-pr-unit").value.trim() || "Nos";
    const notes = r.querySelector(".mgr-pr-notes").value.trim() || null;
    if (item_name && quantity > 0) {
      lines.push({ item_id, item_name, part_number, quantity, unit, notes });
    }
  });

  if (!lines.length) {
    showToast("Please add at least one valid line item", "error");
    return;
  }

  try {
    const res = await apiRequest("/api/v1/requisitions", {
      method: "POST",
      body: JSON.stringify({ department_id, required_by, priority, vendor_id, purpose, approval_required, lines })
    });
    if (submitImmediately) {
      await apiRequest(`/api/v1/requisitions/${res.id}/submit`, { method: "POST" });
      showToast(`PR ${res.number} submitted and approved.`, "success");
    } else {
      showToast(`PR ${res.number} saved as draft.`, "success");
    }
    closeModal();
    renderCurrentPage();
  } catch (_) {}
};

window.submitPRAction = async function(prId) {
  try {
    const res = await apiRequest(`/api/v1/requisitions/${prId}/submit`, { method: "POST" });
    showToast(res.message || "Requisition submitted.", "success");
    renderCurrentPage();
  } catch (_) {}
};

// CREATE PO MODAL
let poLineRowCounter = 0;

window.openCreatePOModal = async function() {
  const items = await apiRequest("/api/v1/items");

  openModal("Create Purchase Order", `
    <form id="create-po-form">
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Select Vendor *</label>
          <div style="position:relative;">
            <input type="search" id="po-vendor-input" class="form-input" style="padding-right:36px;" placeholder="Type to search vendors..." onfocus="openPOVendorMenu(this)" oninput="searchPOVendorMenu(this)" autocomplete="off">
            <div id="po-vendor-menu" hidden style="position:absolute;z-index:20;top:100%;left:0;right:0;max-height:240px;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:6px;box-shadow:0 8px 20px #0002;"></div>
          </div>
          <input type="hidden" id="po-vendor" value="">
        </div>
        <div class="form-group">
          <label class="form-label">Expected Delivery Date</label>
          <input type="date" id="po-delivery-date" class="form-input">
        </div>
      </div>

      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Payment Terms</label>
          <input type="text" id="po-payment-terms" class="form-input" value="30 Days Net">
        </div>
        <div class="form-group">
          <label class="form-label">Delivery Terms</label>
          <input type="text" id="po-delivery-terms" class="form-input" value="Door Delivery to IBC Plant">
        </div>
      </div>

      <h4 style="margin: 16px 0 8px;">Order Line Items</h4>
      <div id="po-lines-container"></div>
      <button type="button" class="btn btn-secondary btn-sm" onclick="addPOLineRow()" style="margin-bottom:16px;">+ Add Line</button>

      <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:6px; padding:12px; margin-bottom:16px;">
        <div style="display:flex; justify-content:space-between; font-weight:700; font-size:15px; color:var(--color-primary);">
          <span>Live Calculated Grand Total:</span>
          <span id="po-grand-total-preview">INR0.00</span>
        </div>
      </div>

      <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" data-submit-po="false" class="btn btn-secondary">Save Draft PO</button>
        <button type="submit" data-submit-po="true" class="btn btn-primary">Create & Submit PO</button>
      </div>
    </form>
  `);

  window.poItemsMaster = items;
  addPOLineRow();

  document.getElementById("create-po-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitImmediately = e.submitter?.dataset?.submitPo === "true";
    const vendor_id = document.getElementById("po-vendor").value;
    if (!vendor_id) {
      showToast("Please select a vendor", "error");
      return;
    }
    const delivery_date = document.getElementById("po-delivery-date").value || null;
    const payment_terms = document.getElementById("po-payment-terms").value;
    const delivery_terms = document.getElementById("po-delivery-terms").value;
    const approval_required = false;

    const lineRows = document.querySelectorAll(".po-line-row");
    const lines = [];
    lineRows.forEach(row => {
      const item_id = row.querySelector(".po-line-item").value || null;
      const item_name = row.querySelector(".po-line-name").value.trim();
      const part_number = row.querySelector(".po-line-part").value || null;
      const quantity = parseFloat(row.querySelector(".po-line-qty").value) || 0;
      const unit = row.querySelector(".po-line-unit").value.trim() || "Nos";
      const rate = parseFloat(row.querySelector(".po-line-rate").value) || 0;
      const rawTax = parseFloat(row.querySelector(".po-line-tax").value);
      const tax_percent = Number.isNaN(rawTax) ? 18.0 : rawTax;

      if (item_name && quantity > 0) {
        lines.push({ item_id, item_name, part_number, quantity, unit, rate, tax_percent });
      }
    });

    if (lines.length === 0) {
      showToast("Please enter at least one valid line item", "error");
      return;
    }

    try {
      const res = await apiRequest("/api/v1/purchase-orders", {
        method: "POST",
        body: JSON.stringify({
          vendor_id, delivery_date, payment_terms, delivery_terms, approval_required, lines
        })
      });
      if (submitImmediately) {
        const sub = await apiRequest(`/api/v1/purchase-orders/${res.id}/submit`, { method: "POST" });
        showToast(`PO ${res.number}: ${sub.message || "submitted"}`, "success");
      } else {
        showToast(`Purchase Order ${res.number} saved as draft!`, "success");
      }
      closeModal();
      renderCurrentPage();
    } catch (err) {
      // Toast handled
    }
  });
};

let poVendorMatches = [];

window.openPOVendorMenu = function(input) {
  const menu = document.getElementById("po-vendor-menu");
  if (!menu) return;
  menu.hidden = false;
  if (menu.innerHTML === "") loadPOVendors(input.value.trim());
};

window.searchPOVendorMenu = function(input) {
  document.getElementById("po-vendor").value = "";
  const menu = document.getElementById("po-vendor-menu");
  if (!menu) return;
  menu.hidden = false;
  clearTimeout(input._vendorTimer);
  input._vendorTimer = setTimeout(() => loadPOVendors(input.value.trim()), 90);
};

async function loadPOVendors(query) {
  const menu = document.getElementById("po-vendor-menu");
  if (!menu) return;
  menu.innerHTML = '<div style="padding:10px;color:#64748b;font-size:12px;">Loading vendors...</div>';
  try {
    const params = new URLSearchParams({page:"1",page_size:"50"});
    if (query) params.set("q", query);
    const data = await apiRequest(`/api/v1/vendors?${params}`);
    poVendorMatches = data.items || [];
    menu.innerHTML = poVendorMatches.map((v, index) => `<button type="button" data-vendor-index="${index}" style="display:block;width:100%;text-align:left;padding:9px 10px;border:0;border-bottom:1px solid #f1f5f9;background:#fff;cursor:pointer;"><strong>${escapeHtml(v.name)}</strong><span style="color:#64748b;">${v.gstin ? ` (${escapeHtml(v.gstin)})` : ""}</span></button>`).join("") || '<div style="padding:10px;color:#64748b;font-size:12px;">No matching vendors.</div>';
    menu.querySelectorAll("[data-vendor-index]").forEach(button => button.addEventListener("mousedown", event => { event.preventDefault(); selectPOVendor(Number(button.dataset.vendorIndex)); }));
  } catch (_) {
    menu.innerHTML = '<div style="padding:10px;color:#b91c1c;font-size:12px;">Could not load vendors.</div>';
  }
}

window.selectPOVendor = function(index) {
  const v = poVendorMatches[index];
  const menu = document.getElementById("po-vendor-menu");
  const input = document.getElementById("po-vendor-input");
  if (!v || !menu || !input) return;
  input.value = v.name;
  document.getElementById("po-vendor").value = v.id;
  menu.hidden = true;
};

window.addPOLineRow = function() {
  const container = document.getElementById("po-lines-container");
  const rowId = "pol-row-" + (++poLineRowCounter);
  const div = document.createElement("div");
  div.className = "po-line-row";
  div.id = rowId;
  div.style.cssText = "display:grid; grid-template-columns: 2fr 1fr 1fr 1fr 1fr auto; gap:8px; align-items:end; margin-bottom:8px;";

  div.innerHTML = `
    <div>
      <label class="form-label" style="font-size:10px;">Item / Description</label>
      <select class="form-select po-line-item" onchange="onPOLineItemSelect(this, '${rowId}')">
        <option value="">-- Custom / Select Item --</option>
        ${(window.poItemsMaster || []).map(i => `<option value="${escapeHtml(i.id)}" data-name="${escapeHtml(i.name)}" data-part="${escapeHtml(i.part_number||'')}" data-unit="${escapeHtml(i.unit)}" data-rate="${i.default_rate}" data-tax="${i.default_tax_percent}">${escapeHtml(i.name)}</option>`).join("")}
      </select>
      <input type="text" class="form-input po-line-name" placeholder="Item name snapshot" style="margin-top:4px;" required>
      <input type="hidden" class="po-line-part" value="">
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Qty</label>
      <input type="number" class="form-input po-line-qty" value="100" min="1" oninput="recalcPOTotals()" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Unit</label>
      <input type="text" class="form-input po-line-unit" value="Nos" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">Rate (INR)</label>
      <input type="number" class="form-input po-line-rate" value="28.50" step="0.01" oninput="recalcPOTotals()" required>
    </div>
    <div>
      <label class="form-label" style="font-size:10px;">GST %</label>
      <input type="number" class="form-input po-line-tax" value="18" oninput="recalcPOTotals()" required>
    </div>
    <div>
      <button type="button" class="btn btn-danger btn-sm" onclick="document.getElementById('${rowId}').remove(); recalcPOTotals();">Remove</button>
    </div>
  `;
  container.appendChild(div);
  recalcPOTotals();
};

window.onPOLineItemSelect = function(selectEl, rowId) {
  const row = document.getElementById(rowId);
  const selected = selectEl.options[selectEl.selectedIndex];
  if (selected.value) {
    row.querySelector(".po-line-name").value = selected.dataset.name;
    row.querySelector(".po-line-part").value = selected.dataset.part;
    row.querySelector(".po-line-unit").value = selected.dataset.unit;
    row.querySelector(".po-line-rate").value = selected.dataset.rate;
    row.querySelector(".po-line-tax").value = selected.dataset.tax;
  }
  recalcPOTotals();
};

window.recalcPOTotals = function() {
  let subtotal = 0;
  let tax = 0;
  document.querySelectorAll(".po-line-row").forEach(row => {
    const qty = parseFloat(row.querySelector(".po-line-qty")?.value) || 0;
    const rate = parseFloat(row.querySelector(".po-line-rate")?.value) || 0;
    const taxPct = parseFloat(row.querySelector(".po-line-tax")?.value) || 0;
    const lineSub = qty * rate;
    subtotal += lineSub;
    tax += (lineSub * (taxPct / 100));
  });
  const grandTotal = subtotal + tax;
  const preview = document.getElementById("po-grand-total-preview");
  if (preview) preview.textContent = formatCurrency(grandTotal);
};

window.submitPOAction = async function(poId) {
  try {
    await apiRequest(`/api/v1/purchase-orders/${poId}/submit`, { method: "POST" });
    showToast("PO submitted for approval!", "success");
    renderCurrentPage();
  } catch (err) {}
};

window.markSentPOAction = async function(poId) {
  try {
    await apiRequest(`/api/v1/purchase-orders/${poId}/send`, { method: "POST" });
    showToast("PO marked as sent to vendor", "success");
    renderCurrentPage();
  } catch (err) {}
};

window.approvePOModal = function(poId, poNumber) {
  openModal(`Approve PO ${poNumber}`, `
    <p>Are you sure you want to authorize this Purchase Order?</p>
    <div class="form-group" style="margin-top:14px;">
      <label class="form-label">Approval Note</label>
      <input type="text" id="po-approve-note" class="form-input" placeholder="Approved for procurement">
    </div>
    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
      <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn btn-primary" onclick="confirmApprovePO('${poId}')">Approve PO</button>
    </div>
  `);
};

window.confirmApprovePO = async function(poId) {
  const note = document.getElementById("po-approve-note").value;
  try {
    await apiRequest(`/api/v1/purchase-orders/${poId}/approve`, {
      method: "POST",
      body: JSON.stringify({ note })
    });
    showToast("PO Approved!", "success");
    closeModal();
    renderCurrentPage();
  } catch (err) {}
};

// CREATE GRN MODAL
window.openCreateGRNModal = async function() {
  const posData = await apiRequest("/api/v1/purchase-orders?status=approved,sent,part_received&page=1&page_size=500");
  const pos = posData.items || posData;
  const eligiblePOs = pos.filter(p => ["approved", "sent", "part_received"].includes(p.status));

  openModal("Post Goods Receipt Note (GRN)", `
    <form id="create-grn-form">
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Select Approved Purchase Order *</label>
          <select id="grn-po-id" class="form-select" onchange="onGRNPOSelected(this.value)" required>
            <option value="">-- Choose PO --</option>
            ${eligiblePOs.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.number)} - ${escapeHtml(p.vendor_name)} (${escapeHtml(p.status)})</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Receipt Date *</label>
          <input type="date" id="grn-date" class="form-input" value="${new Date().toISOString().split('T')[0]}" required>
        </div>
      </div>

      <div class="form-grid-3">
        <div class="form-group">
          <label class="form-label">Transporter</label>
          <input type="text" id="grn-transporter" class="form-input" placeholder="V-Trans / SafeXpress">
        </div>
        <div class="form-group">
          <label class="form-label">LR / Docket No</label>
          <input type="text" id="grn-lr" class="form-input" placeholder="LR-88992">
        </div>
        <div class="form-group">
          <label class="form-label">Vehicle No</label>
          <input type="text" id="grn-vehicle" class="form-input" placeholder="MH-04-AB-1234">
        </div>
      </div>

      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Supplier Invoice No</label>
          <input type="text" id="grn-inv-no" class="form-input" placeholder="INV-2026-091">
        </div>
        <div class="form-group">
          <label class="form-label">Supplier Invoice Date</label>
          <input type="date" id="grn-inv-date" class="form-input">
        </div>
      </div>

      <h4 style="margin: 14px 0 8px;">Received Quantities Check</h4>
      <div id="grn-lines-container">
        <p style="color:#64748b; font-size:12px;">Select a purchase order above to inspect lines.</p>
      </div>

      <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:20px;">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Post GRN</button>
      </div>
    </form>
  `);

  document.getElementById("create-grn-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const purchase_order_id = document.getElementById("grn-po-id").value;
    const received_date = document.getElementById("grn-date").value;
    const transporter = document.getElementById("grn-transporter").value.trim() || null;
    const lr_number = document.getElementById("grn-lr").value.trim() || null;
    const vehicle_no = document.getElementById("grn-vehicle").value.trim() || null;
    const supplier_invoice_no = document.getElementById("grn-inv-no").value.trim() || null;
    const supplier_invoice_date = document.getElementById("grn-inv-date").value || null;

    const lineRows = document.querySelectorAll(".grn-line-row");
    const lines = [];
    for (const r of lineRows) {
      const po_line_id = r.dataset.poLineId;
      const received_qty = parseFloat(r.querySelector(".grn-rec-qty").value) || 0;
      const accepted_qty = parseFloat(r.querySelector(".grn-acc-qty").value) || 0;
      const rejected_qty = parseFloat(r.querySelector(".grn-rej-qty").value) || 0;
      const rejection_reason = r.querySelector(".grn-rej-reason")?.value || null;

      if (received_qty > 0) {
        if (Math.abs((accepted_qty + rejected_qty) - received_qty) > 0.001) {
          showToast(`Line error: Accepted (${accepted_qty}) + Rejected (${rejected_qty}) must equal Received (${received_qty})`, "error");
          return;
        }
        lines.push({ po_line_id, received_qty, accepted_qty, rejected_qty, rejection_reason });
      }
    }

    if (lines.length === 0) {
      showToast("Please enter received quantities for at least one item", "error");
      return;
    }

    try {
      const res = await apiRequest("/api/v1/grns", {
        method: "POST",
        body: JSON.stringify({
          purchase_order_id, received_date, transporter, lr_number, vehicle_no,
          supplier_invoice_no, supplier_invoice_date, lines
        })
      });
      showToast(`GRN ${res.number} posted! PO status is now ${res.po_status}`, "success");
      closeModal();
      renderCurrentPage();
    } catch (err) {}
  });
};

window.onGRNPOSelected = async function(poId) {
  if (!poId) return;
  const po = await apiRequest(`/api/v1/purchase-orders/${poId}`);
  const container = document.getElementById("grn-lines-container");

  container.innerHTML = `
    <div class="table-responsive">
      <table class="table">
        <thead>
          <tr>
            <th>Item</th>
            <th>Ordered</th>
            <th>Prev Recvd</th>
            <th>Received Qty</th>
            <th>Accepted Qty</th>
            <th>Rejected Qty</th>
          </tr>
        </thead>
        <tbody>
          ${po.lines.map(l => `
            <tr class="grn-line-row" data-po-line-id="${l.id}">
              <td><strong>${escapeHtml(l.item_name_snapshot)}</strong></td>
              <td>${l.quantity} ${escapeHtml(l.unit)}</td>
              <td>${l.received_qty} ${escapeHtml(l.unit)}</td>
              <td>
                <input type="number" class="form-input grn-rec-qty" style="width:90px;" value="${Math.max(0, l.quantity - l.received_qty)}" min="0" step="0.1" oninput="autoBalanceGRN(this)">
              </td>
              <td>
                <input type="number" class="form-input grn-acc-qty" style="width:90px;" value="${Math.max(0, l.quantity - l.received_qty)}" min="0" step="0.1">
              </td>
              <td>
                <input type="number" class="form-input grn-rej-qty" style="width:90px;" value="0" min="0" step="0.1">
              </td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
};

window.autoBalanceGRN = function(inputEl) {
  const row = inputEl.closest(".grn-line-row");
  const rec = parseFloat(inputEl.value) || 0;
  row.querySelector(".grn-acc-qty").value = rec;
  row.querySelector(".grn-rej-qty").value = 0;
};

// ADD ITEM MODAL
window.openAddItemModal = function() {
  openModal("Add Master Item", `
    <form id="add-item-form">
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">SKU Code *</label>
          <input type="text" id="item-sku" class="form-input" placeholder="e.g. HB-1680" required>
        </div>
        <div class="form-group">
          <label class="form-label">Item Name *</label>
          <input type="text" id="item-name" class="form-input" placeholder="Hex Bolt M16 x 80 Grade 8.8" required>
        </div>
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Part Number</label>
          <input type="text" id="item-part" class="form-input" placeholder="HB-1680">
        </div>
        <div class="form-group">
          <label class="form-label">HSN Code</label>
          <input type="text" id="item-hsn" class="form-input" value="7318">
        </div>
      </div>
      <div class="form-grid-3">
        <div class="form-group">
          <label class="form-label">Unit *</label>
          <input type="text" id="item-unit" class="form-input" value="Nos" required>
        </div>
        <div class="form-group">
          <label class="form-label">Default Rate (INR)</label>
          <input type="number" id="item-rate" class="form-input" value="35.00" step="0.01">
        </div>
        <div class="form-group">
          <label class="form-label">Tax %</label>
          <input type="number" id="item-tax" class="form-input" value="18">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">Description</label>
        <textarea id="item-desc" class="form-textarea" rows="2" placeholder="Technical specifications, grade, plating..."></textarea>
      </div>
      <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Item</button>
      </div>
    </form>
  `);

  document.getElementById("add-item-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const sku = document.getElementById("item-sku").value;
    const name = document.getElementById("item-name").value;
    const part_number = document.getElementById("item-part").value;
    const hsn_code = document.getElementById("item-hsn").value;
    const unit = document.getElementById("item-unit").value;
    const default_rate = parseFloat(document.getElementById("item-rate").value) || 0;
    const default_tax_percent = parseFloat(document.getElementById("item-tax").value) || 18;
    const description = document.getElementById("item-desc").value;

    try {
      await apiRequest("/api/v1/items", {
        method: "POST",
        body: JSON.stringify({ sku, name, part_number, hsn_code, unit, default_rate, default_tax_percent, description })
      });
      showToast("Item created successfully", "success");
      closeModal();
      renderCurrentPage();
    } catch (err) {}
  });
};

// ADD VENDOR MODAL
window.openAddVendorModal = function() {
  openModal("Add Master Vendor", `
    <form id="add-vendor-form">
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Vendor Business Name *</label>
          <input type="text" id="v-name" class="form-input" placeholder="e.g. Mahavir Fasteners Pvt Ltd" required>
        </div>
        <div class="form-group">
          <label class="form-label">Contact Person</label>
          <input type="text" id="v-contact" class="form-input" placeholder="Mr. Ramesh Jain">
        </div>
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Email</label>
          <input type="email" id="v-email" class="form-input" placeholder="sales@mahavir.in">
        </div>
        <div class="form-group">
          <label class="form-label">Phone / WhatsApp</label>
          <input type="text" id="v-phone" class="form-input" placeholder="+91 98200 11223">
        </div>
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">GSTIN</label>
          <input type="text" id="v-gstin" class="form-input" placeholder="27AAACM1234F1Z1">
        </div>
        <div class="form-group">
          <label class="form-label">Payment Terms</label>
          <input type="text" id="v-terms" class="form-input" value="30 Days Net">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">Plant / Office Address</label>
        <textarea id="v-addr" class="form-textarea" rows="2" placeholder="Factory Address"></textarea>
      </div>
      <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Vendor</button>
      </div>
    </form>
  `);

  document.getElementById("add-vendor-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("v-name").value;
    const contact_person = document.getElementById("v-contact").value;
    const email = document.getElementById("v-email").value;
    const phone = document.getElementById("v-phone").value;
    const gstin = document.getElementById("v-gstin").value;
    const default_payment_terms = document.getElementById("v-terms").value;
    const address = document.getElementById("v-addr").value;

    try {
      await apiRequest("/api/v1/vendors", {
        method: "POST",
        body: JSON.stringify({ name, contact_person, email, phone, gstin, default_payment_terms, address })
      });
      showToast("Vendor created successfully", "success");
      closeModal();
      renderCurrentPage();
    } catch (err) {}
  });
};

// INVITE USER MODAL
window.openInviteUserModal = async function() {
  openModal("Invite / Add User", `
    <form id="invite-user-form">
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Full Name *</label>
          <input type="text" id="u-name" class="form-input" required>
        </div>
        <div class="form-group">
          <label class="form-label">Work Email *</label>
          <input type="email" id="u-email" class="form-input" required>
        </div>
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label">Role *</label>
          <select id="u-role" class="form-select">
            <option value="employee">Employee</option>
            <option value="manager">Manager</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Department</label>
          <select id="u-dept" class="form-select">
            <option value="">Loading departments...</option>
          </select>
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="u-password">Set Password (optional)</label>
        <input type="password" id="u-password" class="form-input" minlength="8" maxlength="256" autocomplete="new-password" placeholder="At least 8 characters">
        <button type="button" class="btn btn-secondary btn-sm" onclick="const p=document.getElementById('u-password'); p.type=p.type==='password'?'text':'password'; this.textContent=p.type==='password'?'Show password':'Hide password';">Show password</button>
        <small style="color:#64748b;">Set a password now, or leave blank to create an invitation link for the user to set one.</small>
      </div>
      <div style="background:#f8fafc; padding:12px; border-radius:6px; margin-bottom:16px;">
        <div style="font-weight:600; font-size:12px; margin-bottom:6px;">Per-User Capability Flags (Section 2.2):</div>
        <label style="display:flex; align-items:center; gap:8px; font-size:12px; margin-bottom:4px;">
          <input type="checkbox" id="u-can-procure"> <strong>can_procure</strong> (Enquiries, PO create/submit, Vendors)
        </label>
        <label style="display:flex; align-items:center; gap:8px; font-size:12px;">
          <input type="checkbox" id="u-can-receive"> <strong>can_receive</strong> (GRN entry & material checking)
        </label>
      </div>
      <div style="display:flex; justify-content:flex-end; gap:8px;">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Add User</button>
      </div>
    </form>
  `);

  document.getElementById("invite-user-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitButton = e.currentTarget.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    submitButton.textContent = "Creating...";
    const full_name = document.getElementById("u-name").value;
    const email = document.getElementById("u-email").value;
    const role = document.getElementById("u-role").value;
    const department_id = document.getElementById("u-dept").value || null;
    const can_procure = document.getElementById("u-can-procure").checked;
    const can_receive = document.getElementById("u-can-receive").checked;
    const password = document.getElementById("u-password").value;

    try {
      const result = await apiRequest("/api/v1/users", {
        method: "POST",
        body: JSON.stringify({ full_name, email, role, department_id, can_procure, can_receive, ...(password ? { password } : {}) })
      });
      if (result.invite_token) {
        const inviteUrl = `${location.origin}/accept-invitation#token=${encodeURIComponent(result.invite_token)}`;
        window.prompt("Copy this one-time invitation link and share it securely (expires in 24 hours):", inviteUrl);
        showToast("Invitation created. The setup link is shown in the copy dialog.", "success");
      } else {
        showToast("User created and can sign in with the password you set.", "success");
      }
      closeModal();
      renderCurrentPage();
    } catch (err) {
      if (submitButton.isConnected) {
        submitButton.disabled = false;
        submitButton.textContent = "Add User";
      }
    }
  });

  // Show the form immediately; department data can fill in while the user types.
  const departmentSelect = document.getElementById("u-dept");
  apiRequest("/api/v1/departments").then(depts => {
    departmentSelect.replaceChildren(...depts.map(dept => {
      const option = document.createElement("option");
      option.value = dept.id;
      option.textContent = dept.name;
      return option;
    }));
  }).catch(() => {
    if (departmentSelect.isConnected) {
      departmentSelect.replaceChildren(new Option("Department unavailable", ""));
    }
  });
};

window.deactivateUserAction = async function(userId, name) {
  if (confirm(`Are you sure you want to deactivate ${name}? They will immediately lose access.`)) {
    try {
      await apiRequest(`/api/v1/users/${userId}/deactivate`, { method: "POST" });
      showToast("User deactivated and sessions revoked", "info");
      renderCurrentPage();
    } catch (err) {}
  }
};

window.reactivateUserAction = async function(userId) {
  try {
    await apiRequest(`/api/v1/users/${userId}/reactivate`, { method: "POST" });
    showToast("User reactivated", "success");
    renderCurrentPage();
  } catch (err) {}
};

window.deleteUserAction = async function(userId, name) {
  if (!confirm(`Permanently delete ${name}'s account? Accounts linked to procurement records cannot be deleted; deactivate those accounts instead.`)) return;
  try {
    await apiRequest(`/api/v1/users/${userId}`, { method: "DELETE" });
    showToast("Account deleted", "success");
    renderCurrentPage();
  } catch (_) {}
};

window.searchItems = function(term) {
  window.managerItemsQuery = term || "";
  window.managerItemsPage = 0;
  window.changeItemsPage(1);
};

window.viewPODetail = async function(poId) {
  const po = await apiRequest(`/api/v1/purchase-orders/${poId}`);
  openModal(`Purchase Order ${po.number}`, `
    <div style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;">
        <div><strong>Vendor:</strong> ${escapeHtml(po.vendor_name)}</div>
        <div><strong>Status:</strong> ${renderStatusBadge(po.status)}</div>
      </div>
      <div style="margin-top:6px;"><strong>Order Date:</strong> ${formatDate(po.order_date)} ,  <strong>Delivery:</strong> ${formatDate(po.delivery_date)}</div>
      <div style="margin-top:6px;"><strong>Created By:</strong> ${escapeHtml(po.creator_name || '')} ,  <strong>Grand Total:</strong> ${formatCurrency(po.grand_total)}</div>
    </div>
    <h4>Line Items</h4>
    <div class="table-responsive" style="margin-top:8px;">
      <table class="table">
        <thead><tr><th>Item</th><th>Qty</th><th>Received</th><th>Rate</th><th>GST %</th><th>Total</th><th>Action</th></tr></thead>
        <tbody>
          ${po.lines.map(l => `
            <tr>
              <td><strong>${escapeHtml(l.item_name_snapshot)}</strong></td>
              <td>${l.quantity} ${escapeHtml(l.unit)}</td>
              <td>${l.received_qty} ${escapeHtml(l.unit)}</td>
              <td>${formatCurrency(l.rate)}</td>
              <td>${l.tax_percent}%</td>
              <td><strong>${formatCurrency(l.line_total)}</strong></td>
              <td>${po.status === 'draft' ? `<button class="btn btn-danger btn-sm" onclick="deletePOLine(${jsArg(po.id)}, ${jsArg(l.id)}, ${jsArg(l.item_name_snapshot)})">Delete</button>` : '-'}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `);
};

window.deletePOLine = async function(poId, lineId, itemName) {
  if (!confirm(`Delete line item "${itemName}" from this purchase order?`)) return;
  try {
    await apiRequest(`/api/v1/purchase-orders/${poId}/lines/${lineId}`, { method: "DELETE" });
    showToast("Line item deleted.", "success");
    await viewPODetail(poId);
    renderCurrentPage();
  } catch (_) {}
};

window.deletePOAction = async function(poId, poNumber) {
  if (!confirm(`Delete purchase order ${poNumber}? This cannot be undone.`)) return;
  try {
    await apiRequest(`/api/v1/purchase-orders/${poId}`, { method: "DELETE" });
    showToast("Purchase order deleted.", "success");
    renderCurrentPage();
  } catch (_) {}
};

window.cancelPOModal = function(poId, poNumber) {
  openModal(`Reject / Cancel PO ${poNumber}`, `
    <p>Please provide a reason for cancelling this purchase order:</p>
    <div class="form-group" style="margin-top:14px;">
      <label class="form-label">Reason *</label>
      <textarea id="po-cancel-reason" class="form-textarea" rows="3" required placeholder="Specify reason..."></textarea>
    </div>
    <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
      <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn btn-danger" onclick="confirmCancelPO('${poId}')">Confirm Cancel</button>
    </div>
  `);
};

window.confirmCancelPO = async function(poId) {
  const reason = document.getElementById("po-cancel-reason").value.trim();
  if (!reason) { showToast("Reason is required", "error"); return; }
  try {
    await apiRequest(`/api/v1/purchase-orders/${poId}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason })
    });
    showToast("Purchase order cancelled", "info");
    closeModal();
    renderCurrentPage();
  } catch (_) {}
};

window.viewGRNDetail = async function(grnId) {
  const grn = await apiRequest(`/api/v1/grns/${grnId}`);
  openModal(`GRN ${grn.number}`, `
    <div style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;">
        <div><strong>PO:</strong> ${escapeHtml(grn.po_number)} ,  <strong>Vendor:</strong> ${escapeHtml(grn.vendor_name)}</div>
        <div><strong>Status:</strong> ${renderStatusBadge(grn.status)}</div>
      </div>
      <div style="margin-top:6px;"><strong>Received Date:</strong> ${formatDate(grn.received_date)} ,  <strong>By:</strong> ${escapeHtml(grn.receiver_name || '')}</div>
      <div style="margin-top:6px;"><strong>LR / Transporter:</strong> ${escapeHtml(grn.lr_number || '-')} / ${escapeHtml(grn.transporter || '-')}</div>
    </div>
    <h4>Received Lines</h4>
    <div class="table-responsive" style="margin-top:8px;">
      <table class="table">
        <thead><tr><th>Item</th><th>Ordered</th><th>Received</th><th>Accepted</th><th>Rejected</th></tr></thead>
        <tbody>
          ${grn.lines.map(l => `
            <tr>
              <td><strong>${escapeHtml(l.item_name_snapshot)}</strong></td>
              <td>${l.ordered_qty} ${escapeHtml(l.unit)}</td>
              <td>${l.received_qty} ${escapeHtml(l.unit)}</td>
              <td>${l.accepted_qty} ${escapeHtml(l.unit)}</td>
              <td>${l.rejected_qty} ${escapeHtml(l.unit)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `);
};

window.navigateTo = function(pageName) {
  document.querySelectorAll(".nav-item").forEach(i => {
    if (i.dataset.page === pageName) i.classList.add("active");
    else i.classList.remove("active");
  });
  currentPage = pageName;
  renderCurrentPage();
};
