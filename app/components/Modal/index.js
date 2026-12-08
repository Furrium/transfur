import React, { Component } from 'react';
import ReactDOM from 'react-dom';
import PropTypes from 'prop-types';
import './modal.scss';

const modalRoot = document.querySelector('#modal-root');

// Must stay in step with the close animation in modal.scss. The dialog is kept mounted for
// this long so the exit can play, because the element is removed by whichever parent set
// the state, not by anything in here.
const CLOSE_ANIMATION_MS = 140;

class Modal extends Component {
  static propTypes = {
    onClose: PropTypes.func.isRequired,
    className: PropTypes.string,
    children: PropTypes.node,
    // A dialog the user must resolve cannot be dismissed by clicking away or pressing
    // Escape. IdleModal is the one that needs this: it used to pass an empty onClose,
    // which meant the scrim looked clickable and did nothing.
    dismissible: PropTypes.bool,
  };

  static defaultProps = {
    className: '',
    dismissible: true,
  };

  state = {closing: false};

  componentDidMount() {
    this.mounted = true;
  }

  componentWillUnmount() {
    this.mounted = false;
    clearTimeout(this.closeTimer);
  }

  // Every close from inside the shell - the scrim, and the X button once MiniModal routes
  // through it - runs the exit before asking the owner to unmount. A close the owner
  // starts itself still removes the dialog immediately; that is the caller's own button
  // and it is not this component's to intercept.
  requestClose = () => {
    if (this.state.closing) {
      return;
    }

    this.setState({closing: true});
    this.closeTimer = setTimeout(() => {
      if (this.props.onClose) {
        this.props.onClose();
      }

      // Some dialogs pass a no-op onClose because their lifetime is decided elsewhere, and
      // some owners ignore the request. Either way the exit has finished but the element
      // was not removed - and a scrim stuck at opacity 0 still covers the window and
      // swallows every click. Reverting restores both the dialog and the pointer.
      if (this.mounted) {
        this.setState({closing: false});
      }
    }, CLOSE_ANIMATION_MS);
  };

  onOverlayClick = () => {
    if (!this.props.dismissible) {
      return;
    }

    // Selecting text inside the dialog and releasing outside it should not close. The
    // guard is on the model, not on the wrapper, so a drag that ends anywhere still
    // selects.
    const selected = window.getSelection() ? window.getSelection().toString() : '';
    if (selected) {
      return;
    }

    this.requestClose();
  };

  onOverlayKeyDown = (event) => {
    if (event.key !== 'Escape' || !this.props.dismissible) {
      return;
    }

    event.stopPropagation();
    this.requestClose();
  };

  render() {
    const { className, children } = this.props;

    return ReactDOM.createPortal(
      <div
        className="modal__overlay"
        data-closing={this.state.closing ? 'true' : undefined}
        onClick={this.onOverlayClick}
        onKeyDown={this.onOverlayKeyDown}
        role="presentation"
      >
        <div className={`modal__wrapper ${className}`} onClick={e => e.stopPropagation()}>
          {children}
        </div>
      </div>,
      modalRoot,
    );
  }
}

export default Modal;
