import React, { Component } from 'react';
import ReactDOM from 'react-dom';
import PropTypes from 'prop-types';
import './modal.scss';

const modalRoot = document.querySelector('#modal-root');

// Same close handshake as Modal: the panel stays mounted for the exit animation, then the
// caller unmounts it.
const CLOSE_ANIMATION_MS = 140;

class SideModal extends Component {
  static propTypes = {
    onClose: PropTypes.func.isRequired,
    className: PropTypes.string,
    children: PropTypes.node,
  };

  static defaultProps = {
    className: '',
  };

  state = {closing: false};

  componentDidMount() {
    this.mounted = true;
  }

  componentWillUnmount() {
    this.mounted = false;
    clearTimeout(this.closeTimer);
  }

  requestClose = () => {
    if (this.state.closing) {
      return;
    }

    this.setState({closing: true});
    this.closeTimer = setTimeout(() => {
      if (this.props.onClose) {
        this.props.onClose();
      }

      // The exit has run but the owner did not remove the panel. Reverting is what stops
      // a fully transparent overlay from covering and swallowing clicks.
      if (this.mounted) {
        this.setState({closing: false});
      }
    }, CLOSE_ANIMATION_MS);
  };

  render() {
    const { className, children } = this.props;

    return ReactDOM.createPortal(
      <div
        className="sidemodal__overlay"
        data-closing={this.state.closing ? 'true' : undefined}
        onClick={this.requestClose}
      >
        <div className={`sidemodal__wrapper ${className}`} onClick={e => e.stopPropagation()}>
          {children}
        </div>
      </div>,
      modalRoot,
    );
  }
}

export default SideModal;
