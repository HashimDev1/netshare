#!/usr/bin/env python3
"""
NetShare Staging Deployment Pre-Flight Static Validator
======================================================
Validates docker-compose.staging.yml, .env.staging.example, and
netshare-frontend/nginx.conf without requiring a running Docker daemon.
"""

import sys
import os
import yaml
import re

def main():
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    compose_path = os.path.join(repo_root, "docker-compose.staging.yml")
    env_example_path = os.path.join(repo_root, ".env.staging.example")
    nginx_conf_path = os.path.join(repo_root, "netshare-frontend", "nginx.conf")

    failures = []
    checks_passed = 0

    print("=== NetShare Staging Pre-Flight Static Validation ===")

    # 1. Validate docker-compose.staging.yml exists and parses
    if not os.path.isfile(compose_path):
        failures.append("docker-compose.staging.yml not found")
        return report(failures, checks_passed)

    try:
        with open(compose_path, "r", encoding="utf-8") as f:
            compose = yaml.safe_load(f)
        print("[PASS] docker-compose.staging.yml YAML syntax is valid.")
        checks_passed += 1
    except Exception as e:
        failures.append(f"docker-compose.staging.yml YAML parse error: {e}")
        return report(failures, checks_passed)

    # 2. Check all required services
    services = compose.get("services", {})
    required_services = ["mongo", "mongo-init", "redis", "ml-service", "backend", "frontend"]
    for s in required_services:
        if s in services:
            print(f"[PASS] Required service '{s}' is declared.")
            checks_passed += 1
        else:
            failures.append(f"Missing required service '{s}' in compose file.")

    # 3. Check healthchecks on daemon services
    for s in ["mongo", "redis", "ml-service", "backend"]:
        svc = services.get(s, {})
        if "healthcheck" in svc:
            print(f"[PASS] Service '{s}' defines a healthcheck.")
            checks_passed += 1
        else:
            failures.append(f"Service '{s}' lacks healthcheck configuration.")

    # 4. Check network isolation
    network_name = "netshare-staging-net"
    declared_networks = compose.get("networks", {})
    if network_name in declared_networks:
        print(f"[PASS] Network '{network_name}' is declared.")
        checks_passed += 1
    else:
        failures.append(f"Network '{network_name}' is not declared in top-level networks.")

    for s, svc in services.items():
        nets = svc.get("networks", [])
        if network_name in nets:
            print(f"[PASS] Service '{s}' is attached to '{network_name}'.")
            checks_passed += 1
        else:
            failures.append(f"Service '{s}' is not attached to '{network_name}'.")

    # 5. Check host port exposure safety (only frontend should expose host ports; backend/db must be internal)
    for s, svc in services.items():
        ports = svc.get("ports", [])
        if s == "frontend":
            if any("3000" in str(p) for p in ports):
                print(f"[PASS] Frontend ingress exposes port 3000 on localhost.")
                checks_passed += 1
            else:
                failures.append("Frontend service does not map port 3000.")
        else:
            if ports:
                failures.append(f"SECURITY HAZARD: Service '{s}' exposes host ports {ports}! Internal services must not expose host ports.")
            else:
                print(f"[PASS] Service '{s}' correctly keeps ports internal (no host port bindings).")
                checks_passed += 1

    # 6. Check volume declarations
    volumes = compose.get("volumes", {})
    for v in ["mongo_staging_data", "redis_staging_data"]:
        if v in volumes:
            print(f"[PASS] Persistent volume '{v}' is declared.")
            checks_passed += 1
        else:
            failures.append(f"Persistent volume '{v}' missing from top-level volumes.")

    # 7. Check secrets declaration
    secrets = compose.get("secrets", {})
    if "mongodb_keyfile" in secrets:
        print("[PASS] Secret 'mongodb_keyfile' is declared in compose.")
        checks_passed += 1
    else:
        failures.append("Secret 'mongodb_keyfile' missing from top-level secrets.")

    # 8. Check .env.staging.example
    if os.path.isfile(env_example_path):
        with open(env_example_path, "r", encoding="utf-8") as f:
            env_content = f.read()
        required_env_vars = [
            "MONGO_URI",
            "MONGO_ROOT_USERNAME",
            "MONGO_ROOT_PASSWORD",
            "MONGO_KEYFILE_PATH",
            "JWT_SECRET",
            "REDIS_PASSWORD",
            "FRONTEND_URL",
            "CORS_ORIGINS",
            "ENABLE_ML_ALLOCATION",
            "ENABLE_ML_SHADOW_EVALUATION",
        ]
        for var in required_env_vars:
            if re.search(rf"^{var}=", env_content, re.MULTILINE):
                print(f"[PASS] .env.staging.example defines '{var}'.")
                checks_passed += 1
            else:
                failures.append(f"Variable '{var}' missing from .env.staging.example.")
    else:
        failures.append(".env.staging.example file not found.")

    # 9. Check netshare-frontend/nginx.conf proxying
    if os.path.isfile(nginx_conf_path):
        with open(nginx_conf_path, "r", encoding="utf-8") as f:
            nginx_content = f.read()
        for loc in ["location /api/", "location /socket.io/", "location /health/"]:
            if loc in nginx_content:
                print(f"[PASS] Nginx configuration includes '{loc}'.")
                checks_passed += 1
            else:
                failures.append(f"Nginx configuration missing '{loc}'.")

        if "proxy_set_header Upgrade $http_upgrade" in nginx_content:
            print("[PASS] Nginx configuration includes WebSocket Upgrade headers.")
            checks_passed += 1
        else:
            failures.append("Nginx configuration missing WebSocket Upgrade headers.")
    else:
        failures.append("netshare-frontend/nginx.conf not found.")

    return report(failures, checks_passed)

def report(failures, checks_passed):
    print("\n-----------------------------------------------------")
    if failures:
        print(f"FAILED: {len(failures)} staging pre-flight checks failed:")
        for f in failures:
            print(f"  - {f}")
        return 1
    else:
        print(f"SUCCESS: All {checks_passed} staging pre-flight static checks passed.")
        return 0

if __name__ == "__main__":
    sys.exit(main())
