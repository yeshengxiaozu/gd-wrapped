// Collapsible bilingual FAQ panel shown below both the import and report views.

import { t } from '../core/i18n.js';
import { el } from './dom.js';

export function renderFaqSection(container, state, handlers) {
  const s = t(state.lang);
  container.replaceChildren();

  const details = el('details', {
    className: 'audit-details faq-details',
    open: Boolean(state.faqOpen),
    onToggle: (e) => handlers.onToggleFaq(e.currentTarget.open),
  },
    el('summary', { className: 'audit-summary' },
      el('span', { className: 'audit-arrow', text: '▸' }),
      el('strong', { text: s.faqTitle }),
      el('span', { className: 'audit-badge', text: s.faqBadge }),
    ),
    el('div', { className: 'faq-list' },
      s.faqItems.map((item) =>
        el('div', { className: 'faq-item' },
          el('h3', { className: 'faq-q', text: item.q }),
          item.a.split('\n').map((para) => el('p', { className: 'faq-a', text: para })),
        ),
      ),
    ),
  );

  container.appendChild(details);
}
