import test from 'tape';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {AuctionBasket} from '../index';
import {I18nContext} from '../../../utils/i18n';

// The edit footer used to be nine same-weight buttons in one row, with the destructive one
// sitting next to the primary. These assertions are about that shape, not about the wording:
// how many actions compete for attention, and whether the destructive one is behind a menu.

// Keys stand in for text so the assertions do not depend on a locale.
const translate = key => key;
const blocked = () => {
  throw new Error('No wallet actions in this fixture');
};

const props = {
  order: ['fixture'],
  items: {fixture: {bidAmount: '10', blindAmount: '5'}},
  spendableBalance: 100000000,
  network: 'regtest',
  walletType: 'standard',
  names: {},
  watchingNames: [],
  history: {push: blocked},
  addNamesToBasket: blocked,
  removeFromBasket: blocked,
  updateBasketItem: blocked,
  clearBasket: blocked,
  importBasketRows: blocked,
  sendBidMany: blocked,
  showError: blocked,
  showSuccess: blocked,
};

function renderEdit(fixtureState = {}) {
  class Fixture extends AuctionBasket {
    constructor(p) {
      super(p);
      this.state = {
        ...this.state,
        step: 'edit',
        rowMeta: {fixture: {state: 'BIDDING', hoursUntilReveal: 12}},
        ...fixtureState,
      };
    }
  }

  const element = document.createElement('div');
  element.innerHTML = renderToStaticMarkup(
    <I18nContext.Provider value={{t: translate}}>
      <Fixture {...props} />
    </I18nContext.Provider>,
  );
  return element;
}

test('the footer has one primary action, and quiet ones for editing', t => {
  const view = renderEdit();

  t.equal(
    view.querySelectorAll('.auction-basket__footer .auction-basket__btn').length,
    2,
    'only two buttons get button weight: more, and review',
  );
  t.equal(
    view.querySelectorAll('.auction-basket__footer-tools .auction-basket__link').length,
    4,
    'list editing is four quiet links',
  );
  t.ok(view.textContent.includes('basketReview'), 'and review is among them');
  t.end();
});

test('the destructive action is behind the menu, not on the row', t => {
  const closed = renderEdit();
  t.equal(closed.querySelector('.auction-basket__more-menu'), null, 'the menu starts closed');
  t.notOk(closed.textContent.includes('basketClear'), 'so clearing is not on screen');

  const open = renderEdit({showMore: true});
  const menu = open.querySelector('.auction-basket__more-menu');

  t.ok(menu, 'and it is there when opened');
  t.equal(menu.querySelectorAll('[role="menuitem"]').length, 4, 'holding the four occasional actions');
  t.ok(menu.textContent.includes('basketCopy'), 'copy');
  t.ok(menu.textContent.includes('basketExportCSV'), 'export');
  t.ok(menu.textContent.includes('basketSplit'), 'split');
  t.ok(menu.textContent.includes('basketClear'), 'and clear');
  t.ok(
    menu.querySelector('.auction-basket__more-item--danger'),
    'with clear marked as the dangerous one',
  );
  t.end();
});

test('the menu is announced as a menu', t => {
  const view = renderEdit({showMore: true});
  const trigger = view.querySelector('.auction-basket__more [aria-haspopup]');

  t.ok(trigger, 'the trigger says it opens something');
  t.equal(trigger.getAttribute('aria-expanded'), 'true', 'and whether it is open');
  t.equal(view.querySelector('.auction-basket__more-menu').getAttribute('role'), 'menu');
  t.end();
});
