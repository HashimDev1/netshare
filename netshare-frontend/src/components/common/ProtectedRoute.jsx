import { Navigate } from "react-router-dom";
import { useAuth } from "../../context/authState";

function ProtectedRoute({ children }) {
  const { user, authLoading } = useAuth();

  if (authLoading) {
    return <h2 style={{ padding: "40px" }}>Loading...</h2>;
  }

  if (!user || user.isVerified !== true) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

export default ProtectedRoute;
