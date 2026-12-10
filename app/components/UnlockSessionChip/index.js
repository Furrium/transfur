import React, {Component} from 'react';
import PropTypes from 'prop-types';
import walletClient from '../../utils/walletClient';
import {I18nContext} from '../../utils/i18n';
import './index.scss';

// Shows that the wallet is unlocked and for how much longer, and takes back the unlock.
//
// Without this, a remembered passphrase would be invisible: the user could not tell whether the
// next action will ask, and could not end the window early. Both of those matter more than the
// convenience the session buys.
const POLL_MS = 10000;

export default class UnlockSessionChip extends Component {
  static propTypes = {
    className: PropTypes.string,
  };

  static defaultProps = {
    className: '',
  };

  static contextType = I18nContext;

  state = {remainingMs: 0};

  componentDidMount() {
    this.mounted = true;
    this.refresh();
    // Polled rather than pushed: the session can end without anything in the renderer doing
    // it - it times out, or a lock happens elsewhere - so this has to re-read it.
    this.poll = setInterval(this.refresh, POLL_MS);
    // Counts down between polls so the number moves every second without an IPC call.
    this.tick = setInterval(this.decrement, 1000);
  }

  componentWillUnmount() {
    this.mounted = false;
    clearInterval(this.poll);
    clearInterval(this.tick);
  }

  decrement = () => {
    if (this.state.remainingMs <= 0) {
      return;
    }

    this.setState(state => ({remainingMs: Math.max(0, state.remainingMs - 1000)}));
  };

  refresh = async () => {
    try {
      const status = await walletClient.getUnlockSessionStatus();

      if (this.mounted && status) {
        this.setState({remainingMs: status.remainingMs || 0});
      }
    } catch (error) {
      if (this.mounted) {
        this.setState({remainingMs: 0});
      }
    }
  };

  lockNow = async () => {
    try {
      await walletClient.lock();
    } finally {
      if (this.mounted) {
        this.setState({remainingMs: 0});
      }
    }
  };

  render() {
    const {remainingMs} = this.state;
    const {t} = this.context;
    const {className} = this.props;

    if (remainingMs <= 0) {
      return null;
    }

    const totalSeconds = Math.ceil(remainingMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;

    return (
      <button
        type="button"
        className={`unlock-session-chip ${className}`}
        title={t('headerLockNow')}
        onClick={this.lockNow}
      >
        <span className="unlock-session-chip__dot" />
        <span className="unlock-session-chip__label">{t('headerUnlocked')}</span>
        <span className="unlock-session-chip__time">
          {`${minutes}:${String(seconds).padStart(2, '0')}`}
        </span>
      </button>
    );
  }
}
