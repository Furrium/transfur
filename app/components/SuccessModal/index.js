import React, { Component } from 'react';
import PropTypes from 'prop-types';
import Modal from '../Modal';
import Blocktime from '../Blocktime';
import './SuccessModal.scss';
import {I18nContext} from "../../utils/i18n";

// This used to carry its own overlay and portal, positioned with `margin: 8rem auto`. That
// put the confirmation further from the middle than any other dialog and gave it neither
// the centring nor the entrance the shared shell now has. It goes through Modal instead,
// and only its success surface is its own.
class SuccessModal extends Component {
  static propTypes = {
    onClose: PropTypes.func.isRequired,
    className: PropTypes.string,
    bidAmount: PropTypes.number,
    maskAmount: PropTypes.number,
    revealStartBlock: PropTypes.number,
  };

  static defaultProps = {
    className: '',
    bidAmount: 0,
    maskAmount: 0,
    revealStartBlock: '0',
  };

  static contextType = I18nContext;

  // Closing has to go through the shell, or the owner unmounts the dialog on the same tick and
  // there is nothing left to animate. Falls back to the direct call if there is no shell.
  requestClose = () => {
    if (this.modal && this.modal.requestClose) {
      this.modal.requestClose();
      return;
    }

    this.props.onClose();
  };

  render() {
    const {t} = this.context;
    const { className, onClose, bidAmount, maskAmount, revealStartBlock } = this.props;

    return (
      <Modal
        ref={element => {
          this.modal = element;
        }}
        className={`success_modal ${className}`}
        placement="corner"
        onClose={onClose}
      >
        <button
          type="button"
          className="success_modal__close_icon"
          aria-label="Close"
          onClick={this.requestClose}
        />
        <div className="success_modal__headline">
          <div className="success_modal__header">
            <div className="success_modal__success_icon" />
            <div className="success_modal__headline__title">{t('bidPlaced')}</div>
          </div>
          <div className="success_modal__description">{t('yourBid')}</div>
          <div className="success_modal__value">{`${bidAmount} HNS`}</div>
          <div className="success_modal__description">{t('lockup')}</div>
          <div className="success_modal__value">{maskAmount ? `${maskAmount} HNS` : ' - '}</div>
          <div className="success_modal__reveal_wrapper">
            <div className="success_modal__description">{t('revealStart')}:</div>
            <div className="success_modal__value"><Blocktime height={revealStartBlock} fromNow /></div>
            <div className="success_modal__value--date">{t('block')} #{revealStartBlock}</div>
          </div>
        </div>
      </Modal>
    );
  }
}

export default SuccessModal;
