import React, { Component } from 'react';
import c from 'classnames';
import './notification.scss';
import PropTypes from 'prop-types';
import { connect } from 'react-redux';
import { clear } from '../../ducks/notifications'
import { I18nContext } from '../../utils/i18n';

// Must stay in step with `fns-toast-out` in notification.scss. The element is removed by the
// store, not by anything here, so the leave has to finish before clear is dispatched.
const LEAVE_MS = 150;
const AUTO_DISMISS_MS = 7000;

@connect(
  (state) => ({
    message: state.notifications.message,
    type: state.notifications.type,
    explorer: state.node.explorer,
  }),
  (dispatch) => ({
    clear: () => dispatch(clear())
  })
)
export default class Notification extends Component {
  static contextType = I18nContext;

  static propTypes = {
    message: PropTypes.string.isRequired,
    type: PropTypes.oneOf([
      'success',
      'error'
    ]).isRequired,
    explorer: PropTypes.object.isRequired
  };

  state = {leaving: false};

  componentDidMount() {
    if (this.props.message) {
      this.arm();
    }
  }

  componentDidUpdate(prevProps) {
    // The timer belongs to the message, not to every re-render of the app around it: the old
    // version re-armed on any update, so a busy screen kept a notification up indefinitely.
    if (prevProps.message !== this.props.message) {
      this.disarm();

      if (this.props.message) {
        this.setState({leaving: false});
        this.arm();
      }
    }
  }

  componentWillUnmount() {
    this.disarm();
  }

  arm = () => {
    this.disarm();
    this.dismissTimer = setTimeout(this.beginLeave, AUTO_DISMISS_MS);
  };

  disarm = () => {
    clearTimeout(this.dismissTimer);
    clearTimeout(this.leaveTimer);
  };

  // Both the timer and the close button end the same way: play the retraction, then let the
  // store remove it. Clearing first would take the element away mid-animation.
  beginLeave = () => {
    if (this.state.leaving) {
      return;
    }

    this.disarm();
    this.setState({leaving: true});
    this.leaveTimer = setTimeout(() => this.props.clear(), LEAVE_MS);
  };

  render() {
    if (!this.props.message) {
      return null;
    }

    const name = c(
      'notification',
      `notification--${this.props.type}`,
      {'notification--leaving': this.state.leaving},
    );
    const { t } = this.context;

    return (
      <div
        aria-live={this.props.type === 'error' ? 'assertive' : 'polite'}
        className={name}
        role={this.props.type === 'error' ? 'alert' : 'status'}
      >
        <button
          aria-label={t('notificationDismiss')}
          className="notification__close"
          onClick={this.beginLeave}
          type="button"
        />
        <div className="notification__message">{this.renderMessage()}</div>
        {this.renderCreateIssue()}
      </div>
    );
  }

  renderMessage() {
    const { message, explorer } = this.props;
    const match = String(message).match(/[a-f0-9]{64}/i);

    if (!match || !explorer || !explorer.tx) {
      return message;
    }

    const hash = match[0];
    const before = message.slice(0, match.index);
    const after = message.slice(match.index + hash.length);
    const url = explorer.tx.replace('%s', hash);

    return (
      <span>
        {before}
        <button
          className="notification__tx-link"
          type="button"
          onClick={() => require("electron").shell.openExternal(url)}
          title={url}
        >
          {hash}
        </button>
        {after}
      </span>
    );
  }

  renderCreateIssue() {
    const { type } = this.props;
    const { t } = this.context;

    if (type !== 'error') {
      return null;
    }

    return (
      <div className="notification__issue-wrapper">
        <div className="notification__issue-wrapper__title">
          {t('notificationIssuePrompt')}
        </div>
        <div
          className="notification__issue-wrapper__action"
          onClick={() => {
            const pkg = require('../../../package.json');
            require("electron").shell.openExternal(pkg.bugs.url);
          }}
        >
          {t('notificationCreateBugReport')}
        </div>
      </div>
    )
  }
}
