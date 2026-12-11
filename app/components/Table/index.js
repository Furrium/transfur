import React, { Component } from 'react';
import PropTypes from "prop-types";
import classNames from 'classnames';
import './index.scss';

export class Table extends Component {
  render() {
    return (
      <div className={`table ${this.props.className}`}>
        {this.props.children}
      </div>
    )
  }
}

export class HeaderRow extends Component {
  render() {
    return (
      <div className="table__header">
        {this.props.children}
      </div>
    )
  }
}

export class HeaderItem extends Component {
  static propTypes = {
    shrink: PropTypes.number,
    grow: PropTypes.number,
    width: PropTypes.string,
    align: PropTypes.oneOf(['left', 'right', 'center']),
    className: PropTypes.string,
  };

  render() {
    const {
      shrink,
      grow,
      width,
      align,
      className,
    } = this.props;

    return (
      <div
        className={classNames('table__header__item', className)}
        style={{
          flexShrink: shrink,
          flexGrow: grow,
          width: width,
          textAlign: align,
        }}
      >
        {this.props.children}
      </div>
    )
  }
}

export class TableRow extends Component {
  render() {
    const {
      children,
      className,
      onClick,
      onKeyDown,
      tabIndex,
      role,
      'aria-label': ariaLabel,
    } = this.props;

    // A row that acts as a link has to be reachable and operable from the keyboard, so the
    // semantics travel with the handler. Without these a row is mouse-only, which is worse
    // than the single link it replaced.
    return (
      <div
        className={classNames('table__row', className)}
        onClick={onClick}
        onKeyDown={onKeyDown}
        tabIndex={tabIndex}
        role={role}
        aria-label={ariaLabel}
      >
        {children}
      </div>
    )
  }
}

export class TableItem extends Component {
  static propTypes = {
    shrink: PropTypes.number,
    grow: PropTypes.number,
    width: PropTypes.string,
    align: PropTypes.oneOf(['left', 'right', 'center']),
    numeric: PropTypes.bool,
  };

  static defaultProps = {
    className: '',
    numeric: false,
  };

  render() {
    const {
      shrink,
      grow,
      width,
      align,
      numeric,
    } = this.props;

    return (
      <div
        className={classNames(
          'table__row__item',
          {'table__row__item--numeric': numeric},
          this.props.className,
        )}
        style={{
          flexShrink: shrink,
          flexGrow: grow,
          width: width,
          textAlign: align,
        }}
      >
        {this.props.children}
      </div>
    )
  }
}
