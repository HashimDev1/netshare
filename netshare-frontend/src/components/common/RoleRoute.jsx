import { Navigate } from "react-router-dom";
import { useAuth } from "../../context/authState";
import { getAuthorizedHomeRoute } from "../../context/authSessionHelpers";

function RoleRoute({ allowedRoles, children }) {
  const { user, authLoading } = useAuth();

  if (authLoading) {
    return <h2 style={{ padding: "40px" }}>Loading...</h2>;
  }

  if (!user || user.isVerified !== true) {
    return <Navigate to="/login" replace />;
  }

  if (!allowedRoles.includes(user.role)) {
    return <Navigate to={getAuthorizedHomeRoute(user.role)} replace />;
  }

  return children;
}

export default RoleRoute;
