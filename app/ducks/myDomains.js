import walletClient from '../utils/walletClient';
import * as networks from "hsd/lib/protocol/networks";

const FETCH_MY_NAMES_START = 'app/myDomains/fetchMyNamesStart';
const FETCH_MY_NAMES_STOP = 'app/myDomains/fetchMyNamesStop';
const ADD_NAME = 'app/myDomains/addName';
const ADD_NAMES = 'app/myDomains/addNames';
const SET_NAMES = 'app/myDomains/setNames';
const FETCH_MY_AUCTIONS_START = 'app/myDomains/fetchMyAuctionsStart';
const FETCH_MY_AUCTIONS_STOP = 'app/myDomains/fetchMyAuctionsStop';
const SET_MY_AUCTIONS = 'app/myDomains/setMyAuctions';
const SET_MY_AUCTIONS_ERROR = 'app/myDomains/setMyAuctionsError';

const initialState = {
  names: {},
  isFetching: false,
  // Auctions this wallet opened that have not finished. Kept apart from `names`, which is
  // registered names only - sharing one collection would mean every consumer had to re-filter.
  auctions: [],
  auctionsError: '',
  isFetchingAuctions: false,
  errorMessage: '',
};

export const setNames = (names = {}) => ({
  type: SET_NAMES,
  payload: names,
});

export const getMyAuctions = () => async (dispatch, getState) => {
  if (getState().myDomains.isFetchingAuctions) {
    return;
  }

  dispatch({type: FETCH_MY_AUCTIONS_START});

  try {
    const auctions = await walletClient.getMyAuctions();
    dispatch({type: SET_MY_AUCTIONS, payload: auctions || []});
    dispatch({type: SET_MY_AUCTIONS_ERROR, payload: ''});
  } catch (error) {
    // An empty list and a failed read look identical to the user, and the first version of
    // this swallowed the difference: a scan that matched nothing because it was reading the
    // wrong object looked exactly like "you have no auctions". The message is kept so the
    // page can say which one happened.
    dispatch({type: SET_MY_AUCTIONS, payload: []});
    dispatch({
      type: SET_MY_AUCTIONS_ERROR,
      payload: (error && error.message) || String(error),
    });
  } finally {
    dispatch({type: FETCH_MY_AUCTIONS_STOP});
  }
};

export const getMyNames = () => async (dispatch, getState) => {
  const {
    myDomains: {
      isFetching,
    },
    node: {
      network,
      chain: {
        height: currentHeight,
      }
    },
  } = getState();

  if (isFetching) return;

  dispatch({ type: FETCH_MY_NAMES_START });

  try {
    const result = await walletClient.getNames();
    let ret = {};
    let len = 0;

    const {treeInterval, biddingPeriod, revealPeriod} = networks[network].names
    const auctionPeriod = treeInterval + 1 + biddingPeriod + revealPeriod

    for (let i = 0; i < result.length; i++) {
      const domain = result[i];
      const {owner, name, height} = domain;

      // Reveal period hasn't ended, final owner not yet known
      if ((height + auctionPeriod) > currentHeight ) {
        continue;
      }

      const coin = await walletClient.getCoin(owner.hash, owner.index);
      if (coin) {
        ret[name] = domain;
        len++;
      }
    }

    dispatch({
      type: SET_NAMES,
      payload: ret,
    });

    dispatch({ type: FETCH_MY_NAMES_STOP });

  } catch (error) {
    dispatch({
      type: FETCH_MY_NAMES_STOP,
      payload: new Error(error.message),
      error: true,
    });
  }
};

export default function myDomainsReducer(state = initialState, action) {
  const {type, payload, error} = action;
  switch (type) {
    case FETCH_MY_NAMES_START:
      return {
        ...state,
        isFetching: true,
        errorMessage: '',
      };
    case FETCH_MY_NAMES_STOP:
      return error
        ? {
          ...state,
          isFetching: false,
          errorMessage: error.message,
        }
        : {
          ...state,
          isFetching: false,
          errorMessage: '',
        };
    case FETCH_MY_AUCTIONS_START:
      return {
        ...state,
        isFetchingAuctions: true,
      };
    case FETCH_MY_AUCTIONS_STOP:
      return {
        ...state,
        isFetchingAuctions: false,
      };
    case SET_MY_AUCTIONS:
      return {
        ...state,
        auctions: payload,
      };
    case SET_MY_AUCTIONS_ERROR:
      return {
        ...state,
        auctionsError: payload,
      };
    case SET_NAMES:
      return {
        ...state,
        names: payload,
      };
    case ADD_NAMES:
      return {
        ...state,
        names: {
          ...state.names,
          ...payload,
        },
      };
    case ADD_NAME:
      return {
        ...state,
        names: {
          ...state.names,
          [payload.name]: payload,
        },
      };
    default:
      return state;
  }
}
