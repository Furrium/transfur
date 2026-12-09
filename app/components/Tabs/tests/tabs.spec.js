import test from 'tape';
import React from 'react';
import {mount} from 'enzyme';
import Tabs from '../index';

const TABS = [
  {id: 'details', label: 'Details'},
  {id: 'records', label: 'Records'},
  {id: 'selling', label: 'Sell'},
];

const makeTabs = (active = 'records') => {
  const changes = [];
  const wrapper = mount(
    <Tabs
      idPrefix="spec"
      label="Domain sections"
      tabs={TABS}
      active={active}
      onChange={id => changes.push(id)}
    />,
  );

  return {wrapper, changes};
};

test('one tab per section, and only the selected one is announced as selected', t => {
  const {wrapper} = makeTabs('records');
  const tabs = wrapper.find('button[role="tab"]');

  t.equal(tabs.length, 3, 'every section has a tab');
  t.deepEqual(tabs.map(tab => tab.text()), ['Details', 'Records', 'Sell']);
  t.deepEqual(tabs.map(tab => tab.prop('aria-selected')), [false, true, false], 'only the active one is selected');
  t.equal(wrapper.find('div[role="tablist"]').prop('aria-label'), 'Domain sections');

  // The bar is one stop in the tab order, not one per section: otherwise tabbing through the
  // page means pressing Tab past every section before reaching the content.
  t.deepEqual(tabs.map(tab => tab.prop('tabIndex')), [-1, 0, -1], 'only the selected tab is reachable by Tab');
  wrapper.unmount();
  t.end();
});

test('clicking a tab asks for it', t => {
  const {wrapper, changes} = makeTabs('records');
  wrapper.find('button[role="tab"]').at(2).simulate('click');
  t.deepEqual(changes, ['selling'], 'the clicked id is the one reported');
  wrapper.unmount();
  t.end();
});

test('the arrow keys move along the bar and wrap at the ends', t => {
  // Tabs is controlled: it reports the tab it wants and the page decides. Each case below
  // therefore mounts with the selection it starts from instead of expecting the bar to
  // advance on its own, which is the behaviour the page relies on.
  const next = makeTabs('records');
  next.wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'ArrowRight'});
  t.deepEqual(next.changes, ['selling'], 'right moves to the next tab');
  next.wrapper.unmount();

  const previous = makeTabs('records');
  previous.wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'ArrowLeft'});
  t.deepEqual(previous.changes, ['details'], 'left moves to the previous tab');
  previous.wrapper.unmount();

  const fromLast = makeTabs('selling');
  fromLast.wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'ArrowRight'});
  t.deepEqual(fromLast.changes, ['details'], 'right from the last tab wraps to the first');
  fromLast.wrapper.unmount();

  const fromFirst = makeTabs('details');
  fromFirst.wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'ArrowLeft'});
  t.deepEqual(fromFirst.changes, ['selling'], 'left from the first tab wraps to the last');
  fromFirst.wrapper.unmount();

  t.end();
});

test('Home and End jump to the ends, and other keys are left alone', t => {
  const {wrapper, changes} = makeTabs('records');

  wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'Home'});
  t.equal(changes[0], 'details');

  wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'End'});
  t.equal(changes[1], 'selling');

  wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'Enter'});
  wrapper.find('div[role="tablist"]').simulate('keydown', {key: 'a'});
  t.equal(changes.length, 2, 'keys that are not part of the model change nothing');

  wrapper.unmount();
  t.end();
});
