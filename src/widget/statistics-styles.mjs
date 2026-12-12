// antigravity-quota-injector 0.1.236 · src/client/styles.css
export const statisticsStyles = `
/* Shadow DOM 内使用顶层 dialog 和 popover，消除浏览器自带边距及面板表单宽度。 */
#aq-usage-stats-modal {
  margin: 0;
  border: 0;
  max-width: none;
  max-height: none;
  width: 100vw;
  height: 100vh;
  overflow: visible;
  text-align: left;
  -webkit-app-region: no-drag;
}
#aq-usage-stats-modal::backdrop { background: transparent; }
.aq-us-date, .aq-us-select { width: auto; }
#aq-qcap-tooltip {
  position: fixed;
  inset: auto;
  margin: 0;
  min-width: 240px;
  font: 400 11px/1.5 var(--quota-ui-font);
  opacity: 0;
  visibility: hidden;
  transform: translateY(4px);
  transition: opacity 0.12s ease, transform 0.12s ease, visibility 0.12s ease;
}
#aq-qcap-tooltip[data-visible="1"] {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
}
.aq-qp-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 14px;
  font-size: 9px;
  font-weight: 500;
  line-height: 1;
  padding: 0 5px;
  border-radius: 9999px;
  background: rgba(15, 23, 42, 0.045);
  color: #71717a;
  flex-shrink: 0;
}
:host([data-theme="dark"]) .aq-qp-badge {
  background: rgba(255, 255, 255, 0.065);
  color: #9697a3;
}
.aq-qcap-sec {
  margin-top: 2px;
  padding: 7.5px 2px 6px;
  border-top: 1px solid rgba(127, 127, 127, 0.12);
}
.aq-qcap-dot {
  display: inline-block;
  width: 4.5px;
  height: 4.5px;
  border-radius: 9999px;
  background: #10b981;
  vertical-align: middle;
  margin-right: 2.5px;
  transform: translateY(-0.5px);
}
.aq-qcap-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.aq-qcap-table th {
  font-size: 9.5px;
  font-weight: 500;
  color: #71717a;
  padding: 0 0 2.5px;
  text-align: right;
}
.aq-qcap-table th:first-child {
  text-align: left;
}
:host([data-theme="dark"]) .aq-qcap-table th {
  color: #8c8c96;
}
.aq-qcap-table td {
  padding: 2px 0;
  text-align: right;
  white-space: nowrap;
}
.aq-qcap-table td:first-child {
  text-align: left;
  font-weight: 500;
  color: #52525b;
  max-width: 78px;
  overflow: hidden;
  text-overflow: ellipsis;
}
:host([data-theme="dark"]) .aq-qcap-table td:first-child {
  color: #c4c4cc;
}
.aq-qcap-cell {
  display: inline-flex;
  align-items: baseline;
  gap: 2.5px;
  padding: 0 3px;
  margin: 0 -3px;
  border-radius: 4px;
  cursor: pointer;
  transition: background-color 0.12s ease;
}
.aq-qcap-cell:hover {
  background: rgba(15, 23, 42, 0.055);
}
:host([data-theme="dark"]) .aq-qcap-cell:hover {
  background: rgba(255, 255, 255, 0.075);
}
.aq-qcap-m {
  font-weight: 550;
  color: #18181b;
}
.aq-qcap-m.is-est {
  font-weight: 500;
  color: #52525b;
}
.aq-qcap-m.is-drift {
  font-weight: 550;
  color: #c27803;
}
:host([data-theme="dark"]) .aq-qcap-m {
  color: #f4f4f6;
}
:host([data-theme="dark"]) .aq-qcap-m.is-est {
  color: #c4c4cc;
}
:host([data-theme="dark"]) .aq-qcap-m.is-drift {
  color: #fbbf24;
}
.aq-qcap-t {
  font-size: 9.5px;
  color: #71717a;
}
:host([data-theme="dark"]) .aq-qcap-t {
  color: #8c8c96;
}
.aq-qcap-none {
  color: #a1a1aa;
}
:host([data-theme="dark"]) .aq-qcap-none {
  color: #52525b;
}

/* Fast structured hover popover for D4 official-quota matrix cells */
#aq-qcap-tooltip {
  width: 242px;
  max-width: min(260px, calc(100vw - 20px));
  padding: 10px 11px 9px;
  border-radius: 10px;
  background: #ffffff;
  color: #18181b;
  border: 1px solid rgba(15, 23, 42, 0.1);
  box-shadow: 0 14px 34px -8px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.06);
  z-index: 2147483647;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}
:host([data-theme="dark"]) #aq-qcap-tooltip {
  background: #1e1f26;
  color: #f4f4f6;
  border-color: rgba(255, 255, 255, 0.12);
  box-shadow: 0 18px 42px -8px rgba(0, 0, 0, 0.7), 0 3px 12px rgba(0, 0, 0, 0.4);
}
.aq-qcap-pop-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  margin-bottom: 6px;
  border-bottom: 1px solid rgba(127, 127, 127, 0.14);
}
.aq-qcap-pop-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.aq-qcap-pop-rows {
  display: grid;
  gap: 4px;
}
.aq-qcap-pop-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  font-size: 10.5px;
  line-height: 1.35;
}
.aq-qcap-pop-lbl {
  color: #71717a;
  flex-shrink: 0;
}
:host([data-theme="dark"]) .aq-qcap-pop-lbl {
  color: #9697a3;
}
.aq-qcap-pop-val {
  text-align: right;
  font-weight: 500;
  color: inherit;
  white-space: nowrap;
}
.aq-qcap-pop-val strong {
  font-weight: 650;
}
.aq-qcap-pop-sub {
  color: #71717a;
  font-weight: 400;
  font-size: 10px;
  margin-left: 3px;
}
:host([data-theme="dark"]) .aq-qcap-pop-sub {
  color: #8c8c96;
}
.aq-qcap-pop-note {
  font-size: 10px;
  line-height: 1.45;
  color: #71717a;
}
:host([data-theme="dark"]) .aq-qcap-pop-note {
  color: #9697a3;
}
.aq-qcap-pop-foot {
  margin-top: 7px;
  padding-top: 6px;
  border-top: 1px solid rgba(127, 127, 127, 0.12);
  font-size: 9.5px;
  color: #71717a;
}
:host([data-theme="dark"]) .aq-qcap-pop-foot {
  color: #8c8c96;
}

/* 2A Dual-Tab Usage Stats & Account Quota History Modal */
#aq-usage-stats-modal {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  background: rgba(0, 0, 0, 0.34);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  font-family: var(--quota-ui-font);
}
.aq-us-dialog {
  position: relative;
  width: min(880px, calc(100vw - 32px));
  height: min(86vh, 740px);
  max-height: min(86vh, 740px);
  max-width: calc(100vw - 24px);
  border-radius: 14px;
  background: #ffffff;
  color: #18181b;
  border: 1px solid rgba(15, 23, 42, 0.1);
  box-shadow: 0 24px 60px -12px rgba(15, 23, 42, 0.25);
  display: flex;
  flex-direction: column;
  overflow: visible;
  font-size: 12px;
}
.aq-us-hdr {
  cursor: grab;
  user-select: none;
  border-radius: 13px 13px 0 0;
}
.aq-us-hdr:active {
  cursor: grabbing;
}
.aq-us-dlg-resizer {
  position: absolute;
  z-index: 6;
}
.aq-us-dlg-resizer.is-n {
  left: 14px;
  right: 14px;
  top: -5px;
  height: 9px;
  cursor: ns-resize;
}
.aq-us-dlg-resizer.is-s {
  left: 14px;
  right: 14px;
  bottom: -5px;
  height: 9px;
  cursor: ns-resize;
}
.aq-us-dlg-resizer.is-w {
  top: 14px;
  bottom: 14px;
  left: -5px;
  width: 9px;
  cursor: ew-resize;
}
.aq-us-dlg-resizer.is-e {
  top: 14px;
  bottom: 14px;
  right: -5px;
  width: 9px;
  cursor: ew-resize;
}
.aq-us-dlg-resizer.is-nw,
.aq-us-dlg-resizer.is-ne,
.aq-us-dlg-resizer.is-sw,
.aq-us-dlg-resizer.is-se {
  width: 20px;
  height: 20px;
}
.aq-us-dlg-resizer.is-nw {
  left: -6px;
  top: -6px;
  cursor: nwse-resize;
}
.aq-us-dlg-resizer.is-ne {
  right: -6px;
  top: -6px;
  cursor: nesw-resize;
}
.aq-us-dlg-resizer.is-sw {
  left: -6px;
  bottom: -6px;
  cursor: nesw-resize;
}
.aq-us-dlg-resizer.is-se {
  right: -6px;
  bottom: -6px;
  cursor: nwse-resize;
}
:host([data-theme="dark"]) .aq-us-dialog {
  background: #191a20;
  color: #f4f4f6;
  border-color: rgba(255, 255, 255, 0.11);
  box-shadow: 0 28px 70px -12px rgba(0, 0, 0, 0.72);
}
.aq-us-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 16px;
  border-bottom: 1px solid rgba(127, 127, 127, 0.14);
  flex-shrink: 0;
}
.aq-us-hdr-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.aq-us-title {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.015em;
  white-space: nowrap;
}
.aq-us-tabs {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.055);
  gap: 2px;
}
:host([data-theme="dark"]) .aq-us-tabs {
  background: rgba(255, 255, 255, 0.07);
}
.aq-us-tab {
  appearance: none;
  border: 0;
  background: transparent;
  color: #71717a;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.14s ease;
  white-space: nowrap;
}
.aq-us-tab:hover {
  color: #18181b;
}
.aq-us-tab.is-active {
  background: #ffffff;
  color: #18181b;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
:host([data-theme="dark"]) .aq-us-tab {
  color: #9697a3;
}
:host([data-theme="dark"]) .aq-us-tab:hover {
  color: #f4f4f6;
}
:host([data-theme="dark"]) .aq-us-tab.is-active {
  background: rgba(255, 255, 255, 0.13);
  color: #f4f4f6;
  box-shadow: none;
}
.aq-us-hdr-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.aq-us-icon-btn {
  appearance: none;
  border: 1px solid rgba(127, 127, 127, 0.18);
  background: transparent;
  color: #71717a;
  font: inherit;
  font-size: 11px;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  transition: all 0.12s ease;
}
.aq-us-icon-btn:hover {
  color: #18181b;
  background: rgba(15, 23, 42, 0.05);
}
:host([data-theme="dark"]) .aq-us-icon-btn {
  color: #9697a3;
  border-color: rgba(255, 255, 255, 0.12);
}
:host([data-theme="dark"]) .aq-us-icon-btn:hover {
  color: #f4f4f6;
  background: rgba(255, 255, 255, 0.08);
}
.aq-us-close {
  width: 26px;
  padding: 0;
  font-size: 15px;
  border: 0;
}
.aq-us-body {
  padding: 14px 16px 16px;
  overflow: hidden;
  border-radius: 0 0 13px 13px;
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.aq-us-body > *:not(.is-history-sec) {
  flex-shrink: 0;
}
.aq-us-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
}
.aq-us-filter-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aq-us-select,
.aq-us-date {
  height: 27px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(127, 127, 127, 0.24);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11.5px;
  outline: none;
}
:host([data-theme="dark"]) .aq-us-select,
:host([data-theme="dark"]) .aq-us-date {
  background: #23242c;
  border-color: rgba(255, 255, 255, 0.13);
  color-scheme: dark;
}
.aq-us-pills {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.05);
  gap: 2px;
}
:host([data-theme="dark"]) .aq-us-pills {
  background: rgba(255, 255, 255, 0.065);
}
.aq-us-pill {
  appearance: none;
  border: 0;
  background: transparent;
  color: #71717a;
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  padding: 3.5px 9px;
  border-radius: 5px;
  cursor: pointer;
  transition: all 0.12s ease;
  white-space: nowrap;
}
.aq-us-pill:hover {
  color: #18181b;
}
.aq-us-pill.is-active {
  background: #ffffff;
  color: #18181b;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}
:host([data-theme="dark"]) .aq-us-pill {
  color: #9697a3;
}
:host([data-theme="dark"]) .aq-us-pill:hover {
  color: #f4f4f6;
}
:host([data-theme="dark"]) .aq-us-pill.is-active {
  background: rgba(255, 255, 255, 0.13);
  color: #f4f4f6;
  box-shadow: none;
}

/* Summary & KPI cards */
.aq-us-grid-4 {
  display: grid;
  grid-template-columns: repeat(auto-fill, min(204px, 100%));
  gap: 10px;
}
.aq-us-grid-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, min(418px, 100%));
  gap: 10px;
  overflow: hidden;
  padding-bottom: 4px;
  align-content: start;
  flex: 0 1 auto !important;
  max-height: max(168px, calc(100% - 306px));
}
.aq-us-acct-card {
  min-height: 164px;
  border-radius: 11px;
  background: rgba(15, 23, 42, 0.02);
  border: 1px solid rgba(15, 23, 42, 0.09);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  font-variant-numeric: tabular-nums;
}
.aq-us-acct-card.is-current {
  border-color: rgba(59, 130, 246, 0.32);
}
.aq-us-acct-card.is-picked {
  border-color: rgba(16, 185, 129, 0.48);
  box-shadow: 0 0 0 1px rgba(16, 185, 129, 0.16);
}
:host([data-theme="dark"]) .aq-us-acct-card {
  background: rgba(255, 255, 255, 0.028);
  border-color: rgba(255, 255, 255, 0.09);
}
:host([data-theme="dark"]) .aq-us-acct-card.is-current {
  border-color: rgba(96, 165, 250, 0.36);
}
:host([data-theme="dark"]) .aq-us-acct-card.is-picked {
  border-color: rgba(52, 211, 153, 0.48);
  box-shadow: 0 0 0 1px rgba(52, 211, 153, 0.18);
}
.aq-us-acct-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  background: rgba(15, 23, 42, 0.032);
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  cursor: pointer;
  transition: background-color 0.12s ease;
}
.aq-us-acct-hdr:hover {
  background: rgba(15, 23, 42, 0.055);
}
:host([data-theme="dark"]) .aq-us-acct-hdr {
  background: rgba(255, 255, 255, 0.04);
  border-bottom-color: rgba(255, 255, 255, 0.08);
}
:host([data-theme="dark"]) .aq-us-acct-hdr:hover {
  background: rgba(255, 255, 255, 0.065);
}
.aq-us-acct-id {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}
.aq-us-acct-dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  background: #a1a1aa;
  flex-shrink: 0;
}
.aq-us-acct-card.is-current .aq-us-acct-dot {
  background: #3b82f6;
  box-shadow: 0 0 0 2.5px rgba(59, 130, 246, 0.2);
}
:host([data-theme="dark"]) .aq-us-acct-card.is-current .aq-us-acct-dot {
  background: #60a5fa;
  box-shadow: 0 0 0 2.5px rgba(96, 165, 250, 0.24);
}
.aq-us-acct-email {
  font-size: 13px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: #18181b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:host([data-theme="dark"]) .aq-us-acct-email {
  color: #f4f4f6;
}
.aq-us-acct-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.aq-us-cur-tag {
  font-size: 9.5px;
  font-weight: 600;
  padding: 1.5px 6px;
  border-radius: 9999px;
  background: rgba(59, 130, 246, 0.12);
  color: #2563eb;
}
.aq-us-picked-tag {
  font-size: 9.5px;
  font-weight: 600;
  padding: 1.5px 6px;
  border-radius: 9999px;
  background: rgba(16, 185, 129, 0.13);
  color: #059669;
}
:host([data-theme="dark"]) .aq-us-cur-tag {
  background: rgba(96, 165, 250, 0.18);
  color: #93c5fd;
}
:host([data-theme="dark"]) .aq-us-picked-tag {
  background: rgba(52, 211, 153, 0.16);
  color: #6ee7b7;
}
.aq-us-acct-body {
  padding: 10px 12px 11px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.aq-us-pool-blk {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aq-us-pool-blk + .aq-us-pool-blk {
  padding-top: 9px;
  border-top: 1px dashed rgba(127, 127, 127, 0.18);
}
.aq-us-pool-hdr {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.aq-us-pool-name {
  font-size: 11px;
  font-weight: 600;
  color: #52525b;
}
:host([data-theme="dark"]) .aq-us-pool-name {
  color: #c4c4cc;
}
.aq-us-win-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.aq-us-win-grid.is-one {
  grid-template-columns: minmax(0, 1fr);
}
.aq-us-win-box {
  padding: 8px 10px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
:host([data-theme="dark"]) .aq-us-win-box {
  background: rgba(255, 255, 255, 0.035);
  border-color: rgba(255, 255, 255, 0.07);
}
.aq-us-tbl-email {
  font-weight: 550;
  color: #18181b;
}
:host([data-theme="dark"]) .aq-us-tbl-email {
  color: #f4f4f6;
}
.aq-us-card {
  min-height: 101px;
  padding: 11px 12px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.025);
  border: 1px solid rgba(15, 23, 42, 0.075);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}
:host([data-theme="dark"]) .aq-us-card {
  background: rgba(255, 255, 255, 0.032);
  border-color: rgba(255, 255, 255, 0.08);
}
.aq-us-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: #71717a;
}
:host([data-theme="dark"]) .aq-us-card-top {
  color: #9697a3;
}
.aq-us-kpi-val {
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.aq-us-kpi-sub {
  font-size: 10.5px;
  color: #71717a;
  line-height: 1.35;
}
:host([data-theme="dark"]) .aq-us-kpi-sub {
  color: #8c8c96;
}
.aq-us-cap-hero {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.aq-us-cap-money {
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.02em;
}
.aq-us-cap-tok {
  font-size: 12px;
  font-weight: 500;
  color: #71717a;
}
:host([data-theme="dark"]) .aq-us-cap-tok {
  color: #a1a1aa;
}
.aq-us-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1.5px 6px;
  border-radius: 9999px;
  font-size: 10px;
  font-weight: 550;
  white-space: nowrap;
}
.aq-us-badge.is-actual {
  background: rgba(16, 185, 129, 0.13);
  color: #059669;
}
.aq-us-badge.is-est {
  background: rgba(59, 130, 246, 0.12);
  color: #2563eb;
}
.aq-us-badge.is-drift {
  background: rgba(245, 158, 11, 0.15);
  color: #b45309;
}
.aq-us-badge.is-tracking {
  background: rgba(127, 127, 127, 0.14);
  color: #71717a;
}
:host([data-theme="dark"]) .aq-us-badge.is-actual {
  background: rgba(16, 185, 129, 0.18);
  color: #34d399;
}
:host([data-theme="dark"]) .aq-us-badge.is-est {
  background: rgba(96, 165, 250, 0.16);
  color: #60a5fa;
}
:host([data-theme="dark"]) .aq-us-badge.is-drift {
  background: rgba(251, 191, 36, 0.18);
  color: #fbbf24;
}
:host([data-theme="dark"]) .aq-us-badge.is-tracking {
  background: rgba(255, 255, 255, 0.08);
  color: #a1a1aa;
}

/* Section & Chart & Tables */
.aq-us-sec {
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  background: rgba(15, 23, 42, 0.015);
  overflow: hidden;
}
:host([data-theme="dark"]) .aq-us-sec {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.02);
}
.aq-us-sec-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid rgba(127, 127, 127, 0.1);
  font-size: 11.5px;
  font-weight: 600;
}
.aq-us-sec-sub {
  font-size: 10.5px;
  font-weight: 450;
  color: #71717a;
}
:host([data-theme="dark"]) .aq-us-sec-sub {
  color: #8c8c96;
}
.aq-us-chart {
  padding: 14px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aq-us-bars {
  height: 126px;
  display: flex;
  align-items: flex-end;
  gap: 4px;
  padding-top: 8px;
}
.aq-us-bar-col {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  align-items: center;
  cursor: default;
}
.aq-us-bar-fill {
  width: 100%;
  max-width: 28px;
  border-radius: 4px 4px 1px 1px;
  background: #3b82f6;
  opacity: 0.85;
  transition: opacity 0.12s ease, transform 0.12s ease;
  min-height: 2px;
}
.aq-us-bar-fill.is-zero {
  background: rgba(127, 127, 127, 0.18);
  opacity: 0.7;
}
.aq-us-bar-col:hover .aq-us-bar-fill:not(.is-zero) {
  opacity: 1;
  background: #2563eb;
}
:host([data-theme="dark"]) .aq-us-bar-fill {
  background: #60a5fa;
}
:host([data-theme="dark"]) .aq-us-bar-col:hover .aq-us-bar-fill:not(.is-zero) {
  background: #93c5fd;
}
.aq-us-axis {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 9.5px;
  color: #71717a;
  font-variant-numeric: tabular-nums;
}
:host([data-theme="dark"]) .aq-us-axis {
  color: #8c8c96;
}
.aq-us-axis-lbl {
  flex: 1;
  min-width: 0;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aq-us-sec.is-history-sec {
  position: relative;
  flex: 1 1 0%;
  min-height: 120px;
  display: flex;
  flex-direction: column;
}
.aq-us-sec.is-history-sec > .aq-us-sec-hdr {
  flex-shrink: 0;
}
.aq-us-tbl-top-resizer {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 7px;
  cursor: ns-resize;
  z-index: 4;
  border-top: 1.5px solid transparent;
  transition: border-color 0.12s ease;
}
.aq-us-tbl-top-resizer:hover,
.aq-us-tbl-top-resizer.is-resizing {
  border-top-color: rgba(59, 130, 246, 0.55);
}
.aq-us-table-wrap {
  overflow: hidden;
}
.aq-us-table-wrap.is-history-wrap {
  flex: 1 1 0%;
  min-height: 0;
}
.aq-us-table-wrap.is-history-wrap thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #fafafb;
}
:host([data-theme="dark"]) .aq-us-table-wrap.is-history-wrap thead th {
  background: #1f2027;
}
.aq-us-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.aq-us-table th {
  padding: 7px 8px;
  font-size: 10px;
  font-weight: 550;
  color: #71717a;
  text-align: left;
  border-bottom: 1px solid rgba(127, 127, 127, 0.12);
  white-space: nowrap;
}
.aq-us-table th.is-num,
.aq-us-table td.is-num {
  text-align: right;
}
.aq-us-table th.is-sortable {
  cursor: pointer;
  user-select: none;
  transition: color 0.14s ease, background 0.14s ease;
}
.aq-us-table th.is-sortable:hover {
  color: #18181b;
}
.aq-us-table th.is-sortable.is-sorted {
  color: #18181b;
  font-weight: 600;
}
.aq-us-sort-ind {
  display: inline-block;
  margin-left: 3px;
  font-size: 8.5px;
  line-height: 1;
  opacity: 0.78;
}
:host([data-theme="dark"]) .aq-us-table th {
  color: #8c8c96;
}
:host([data-theme="dark"]) .aq-us-table th.is-sortable:hover,
:host([data-theme="dark"]) .aq-us-table th.is-sortable.is-sorted {
  color: #f4f4f6;
}
.aq-us-table td {
  padding: 7px 8px;
  border-bottom: 1px solid rgba(127, 127, 127, 0.08);
  vertical-align: middle;
  white-space: nowrap;
}
.aq-us-table tbody tr:last-child td {
  border-bottom: 0;
  padding-bottom: 10px;
}
.aq-us-table tbody tr:hover td {
  background: rgba(127, 127, 127, 0.045);
}
.aq-us-share {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 96px;
}
.aq-us-share-track {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: rgba(127, 127, 127, 0.16);
  overflow: hidden;
}
.aq-us-share-bar {
  height: 100%;
  border-radius: 999px;
  background: #3b82f6;
}
:host([data-theme="dark"]) .aq-us-share-bar {
  background: #60a5fa;
}
.aq-us-del-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: #a1a1aa;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
}
.aq-us-del-btn:hover {
  color: #dc2626;
  background: rgba(220, 38, 38, 0.1);
}
.aq-us-empty {
  padding: 28px 16px;
  text-align: center;
  color: #71717a;
  font-size: 11.5px;
  line-height: 1.6;
}
:host([data-theme="dark"]) .aq-us-empty {
  color: #8c8c96;
}
.aq-slim-scrollbar-thumb {
  position: absolute;
  top: 0;
  left: 0;
  width: 3px;
  border-radius: 9999px;
  background: rgba(113, 113, 122, 0.4);
  opacity: 0;
  pointer-events: none;
  z-index: 25;
  transition: opacity 220ms ease;
  will-change: transform, height, width, opacity;
}
.aq-slim-scrollbar-thumb.is-horiz {
  width: 0;
  height: 3px;
}
.aq-slim-scrollbar-thumb.is-visible {
  opacity: 1;
  transition: opacity 70ms ease;
}
:host([data-theme="dark"]) .aq-slim-scrollbar-thumb {
  background: rgba(161, 161, 170, 0.45);
}
`;
