import { useCallback, useEffect, useState } from "react";
import { useAuth } from "./authState";
import { useSocket } from "./socketState";
import { CartContext } from "./cartState";
import {
  getMarketplaceCart,
  addMarketplaceCartItem,
  updateMarketplaceCartItem,
  removeMarketplaceCartItem,
  clearMarketplaceCart,
} from "../api/marketplaceApi";

const CART_ELIGIBLE_ROLES = new Set(["platform_client", "node_participant", "both"]);

export function CartProvider({ children }) {
  const { user, token, authLoading } = useAuth();
  const { socket } = useSocket();
  const [cart, setCart] = useState(null);
  const [providerStatus, setProviderStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const hasToken = Boolean(token || localStorage.getItem("netshare_token"));
  const isEligible = Boolean(!authLoading && hasToken && user && CART_ELIGIBLE_ROLES.has(user.role));

  const refreshCart = useCallback(async () => {
    if (authLoading) return null;
    if (!isEligible) {
      setCart(null);
      setError("");
      setLoading(false);
      return null;
    }
    try {
      setLoading(true);
      setError("");
      const data = await getMarketplaceCart();
      setCart(data.cart || null);
      if (data.paymentProvider) setProviderStatus(data.paymentProvider);
      return data.cart || null;
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load cart");
      return null;
    } finally {
      setLoading(false);
    }
  }, [authLoading, isEligible]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshCart();
    }, 0);
    return () => clearTimeout(timer);
  }, [refreshCart]);

  useEffect(() => {
    if (!socket || !isEligible) return undefined;
    const sync = () => {
      void refreshCart();
    };
    socket.on("order:updated", sync);
    return () => socket.off("order:updated", sync);
  }, [socket, isEligible, refreshCart]);

  const addItem = useCallback(async ({ productId, quantity = 1, config = null }) => {
    const data = await addMarketplaceCartItem({ productId, quantity, config });
    setCart(data.cart || null);
    setError("");
    return data.cart;
  }, []);

  const updateQuantity = useCallback(async (itemId, quantity) => {
    const data = await updateMarketplaceCartItem(itemId, quantity);
    setCart(data.cart || null);
    setError("");
    return data.cart;
  }, []);

  const removeItem = useCallback(async (itemId) => {
    const data = await removeMarketplaceCartItem(itemId);
    setCart(data.cart || null);
    setError("");
    return data.cart;
  }, []);

  const clearAll = useCallback(async () => {
    const data = await clearMarketplaceCart();
    setCart(data.cart || null);
    setError("");
    return data.cart;
  }, []);

  return (
    <CartContext.Provider
      value={{
        cart,
        itemCount: Number(cart?.itemCount || 0),
        loading: authLoading || loading,
        error,
        providerStatus,
        refreshCart,
        addItem,
        updateQuantity,
        removeItem,
        clearAll,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}
