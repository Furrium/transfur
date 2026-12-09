import React, {Component} from 'react';
import PropTypes from 'prop-types';
import './index.scss';

// A tab bar for one page's sections.
//
// The containers it replaced stacked every section and let each one be folded away, so the
// page was a column of headers and the section you wanted was somewhere in the middle of it.
// A tab bar shows the set of sections once and one of them at a time.
//
// The keyboard model is the one people expect from a tab bar: arrows move between tabs and
// select as they go, Home and End jump to the ends, and only the selected tab is in the tab
// order so the bar costs one stop instead of one per section.
class Tabs extends Component {
  static propTypes = {
    tabs: PropTypes.arrayOf(PropTypes.shape({
      id: PropTypes.string.isRequired,
      label: PropTypes.string.isRequired,
    })).isRequired,
    active: PropTypes.string.isRequired,
    onChange: PropTypes.func.isRequired,
    label: PropTypes.string,
    idPrefix: PropTypes.string,
  };

  static defaultProps = {
    idPrefix: 'tabs',
  };

  items = [];

  tabId = id => `${this.props.idPrefix}-tab-${id}`;

  panelId = id => `${this.props.idPrefix}-panel-${id}`;

  onKeyDown = event => {
    const {tabs, active, onChange} = this.props;
    const index = tabs.findIndex(tab => tab.id === active);
    let next = null;

    if (event.key === 'ArrowRight') {
      next = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      next = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = tabs.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    onChange(tabs[next].id);

    // Focus follows the selection, so arrowing through the bar keeps the focus ring and the
    // panel in step instead of leaving focus behind on the tab that is no longer selected.
    const element = this.items[next];
    if (element) {
      element.focus();
    }
  };

  render() {
    const {tabs, active, onChange, label} = this.props;

    return (
      <div
        className="tabs"
        role="tablist"
        aria-label={label}
        onKeyDown={this.onKeyDown}
      >
        {tabs.map((tab, i) => {
          const isActive = tab.id === active;

          return (
            <button
              key={tab.id}
              ref={element => {
                this.items[i] = element;
              }}
              id={this.tabId(tab.id)}
              type="button"
              role="tab"
              className={`tabs__tab${isActive ? ' tabs__tab--active' : ''}`}
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              onClick={() => onChange(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
    );
  }
}

export default Tabs;
