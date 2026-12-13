#!/usr/bin/env bash
set -euo pipefail

PG_USER="${PGUSER:-foxcloud_app}"
PG_DB="${PGDATABASE:-kashiear_pos}"
PG_PASSWORD="${PGPASSWORD:-}"
PG_HOST="${PGHOST:-localhost}"
PG_PORT="${PGPORT:-5432}"
CREDENTIALS_FILE="/root/.foxcloud_pg.env"
GENERATED_PASSWORD=0

validate_identifier() {
  local label="$1"
  local value="$2"
  if [[ ! "$value" =~ ^[a-z_][a-z0-9_]{0,62}$ ]]; then
    echo "❌ قيمة غير صالحة لـ $label: يجب أن تحتوي فقط على أحرف إنجليزية صغيرة وأرقام و _"
    exit 1
  fi
}

validate_identifier "PGUSER" "$PG_USER"
validate_identifier "PGDATABASE" "$PG_DB"

if [[ "$PG_USER" == "postgres" && "${ALLOW_SUPERUSER:-false}" != "true" ]]; then
  echo "❌ مرفوض: لا تستخدم حساب postgres (Superuser) للتطبيق. استخدم حسابًا مخصصًا مثل foxcloud_app."
  exit 1
fi

if [[ "$PG_PASSWORD" == "postgres" || "$PG_PASSWORD" == "123456" || "$PG_PASSWORD" == "admin123" ]]; then
  echo "❌ مرفوض: كلمة مرور PGPASSWORD ضعيفة أو افتراضية."
  exit 1
fi

if [[ -z "$PG_PASSWORD" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    PG_PASSWORD="$(openssl rand -hex 24)"
  else
    PG_PASSWORD="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 32)"
  fi
  GENERATED_PASSWORD=1
fi

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo "========================================="
  echo "❌ هذا السكربت يحتاج صلاحية الجذر (sudo)"
  echo "========================================="
  echo "التشغيل الصحيح:"
  echo "  sudo bash scripts/setup-central-postgres.sh"
  exit 1
fi

install_postgres() {
  if command -v psql >/dev/null 2>&1; then
    echo "✅ PostgreSQL موجود بالفعل"
    return 0
  fi

  echo "📦 تثبيت PostgreSQL..."
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y postgresql postgresql-contrib
  elif command -v yum >/dev/null 2>&1; then
    yum install -y postgresql postgresql-server postgresql-contrib
    postgresql-setup initdb || true
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache postgresql postgresql-contrib
    mkdir -p /run/postgresql
    chown postgres:postgres /run/postgresql
    su postgres -c "initdb -D /var/lib/postgresql/data"
  else
    echo "❌ لا يمكن تحديد مدير حزم مناسب لتثبيت PostgreSQL"
    exit 1
  fi
}

harden_conf_files() {
  local conf_file="$1"
  local pg_hba_file="$2"

  if [[ -f "$conf_file" ]]; then
    if grep -qE "^\s*#?\s*listen_addresses\s*=" "$conf_file"; then
      sed -i "s|^\s*#*\s*listen_addresses\s*=.*|listen_addresses = 'localhost'|" "$conf_file"
    else
      echo "listen_addresses = 'localhost'" >> "$conf_file"
    fi

    if grep -qE "^\s*#?\s*password_encryption\s*=" "$conf_file"; then
      sed -i "s|^\s*#*\s*password_encryption\s*=.*|password_encryption = scram-sha-256|" "$conf_file"
    else
      echo "password_encryption = scram-sha-256" >> "$conf_file"
    fi
  fi

  if [[ -f "$pg_hba_file" ]] && ! grep -q "foxcloud-pos-restricted" "$pg_hba_file"; then
    local tmp_hba
    tmp_hba="$(mktemp)"
    {
      printf '# foxcloud-pos-restricted: local database + dedicated role with scram-sha-256 only\n'
      printf 'host    %s    %s    127.0.0.1/32    scram-sha-256\n' "$PG_DB" "$PG_USER"
      printf 'host    %s    %s    ::1/128         scram-sha-256\n\n' "$PG_DB" "$PG_USER"
      cat "$pg_hba_file"
    } > "$tmp_hba"
    mv "$tmp_hba" "$pg_hba_file"
    chown postgres:postgres "$pg_hba_file" 2>/dev/null || true
    chmod 640 "$pg_hba_file" 2>/dev/null || true
  fi
}

configure_postgresql() {
  if command -v pg_ctlcluster >/dev/null 2>&1; then
    local cluster_version
    cluster_version="$(pg_lsclusters --no-header 2>/dev/null | awk '{print $1}' | head -n 1 || true)"
    if [[ -n "$cluster_version" ]]; then
      local cluster_dir="/etc/postgresql/${cluster_version}/main"
      harden_conf_files "$cluster_dir/postgresql.conf" "$cluster_dir/pg_hba.conf"
    fi
  else
    harden_conf_files "/etc/postgresql/postgresql.conf" "/etc/postgresql/pg_hba.conf"
  fi
}

setup_database() {
  echo "🗄️ إعداد مستخدم PostgreSQL محدود الصلاحيات (${PG_USER})..."
  local escaped_pw="${PG_PASSWORD//\'/\'\'}"
  su postgres -c "psql -v ON_ERROR_STOP=1" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${PG_USER}') THEN
    CREATE ROLE ${PG_USER} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD '${escaped_pw}';
  ELSE
    ALTER ROLE ${PG_USER} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD '${escaped_pw}';
  END IF;
END
\$\$;
SQL

  echo "🗄️ إنشاء قاعدة البيانات ${PG_DB}..."
  if ! su postgres -c "psql -lqt | cut -d '|' -f 1 | tr -d ' ' | grep -qx '${PG_DB}'"; then
    su postgres -c "createdb -O ${PG_USER} ${PG_DB}"
  fi

  echo "🔒 تقييد صلاحيات المخطط العام (public schema) ومنح أقل صلاحية لازمة..."
  su postgres -c "psql -v ON_ERROR_STOP=1 -d '${PG_DB}'" <<SQL
REVOKE ALL ON DATABASE ${PG_DB} FROM PUBLIC;
GRANT CONNECT, TEMP ON DATABASE ${PG_DB} TO ${PG_USER};
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO ${PG_USER};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${PG_USER};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${PG_USER};
SQL

  echo "✅ تم إعداد المستخدم محدود الصلاحيات والقاعدة بنجاح"
}

start_postgres_service() {
  echo "🚀 تشغيل خدمة PostgreSQL..."

  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable postgresql >/dev/null 2>&1 || true
    systemctl restart postgresql || service postgresql restart || pg_ctlcluster --skip-systemctl-redirect $(pg_lsclusters --no-header | awk '{print $1}' | head -n 1) start
  else
    service postgresql start || /etc/init.d/postgresql start || true
  fi

  if command -v pg_isready >/dev/null 2>&1; then
    pg_isready -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" || true
  fi
}

verify_connection() {
  echo "🧪 اختبار اتصال PostgreSQL..."
  export PGPASSWORD="$PG_PASSWORD"
  PGPASSWORD="$PG_PASSWORD" psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" -c "SELECT current_user, rolsuper FROM pg_roles WHERE rolname = current_user;" >/tmp/kashiear_postgres_check.txt 2>/tmp/kashiear_postgres_check.err || {
    echo "❌ فشل اتصال PostgreSQL، راجع إعدادات pg_hba.conf و postgresql.conf"
    cat /tmp/kashiear_postgres_check.err || true
    exit 1
  }
  echo "✅ اتصال PostgreSQL نجح (بدون صلاحية Superuser)"
  cat /tmp/kashiear_postgres_check.txt
}

main() {
  install_postgres
  configure_postgresql
  setup_database
  start_postgres_service
  verify_connection

  if [[ "$GENERATED_PASSWORD" -eq 1 ]]; then
    umask 077
    cat > "$CREDENTIALS_FILE" <<EOF
PGHOST=$PG_HOST
PGPORT=$PG_PORT
PGUSER=$PG_USER
PGPASSWORD=$PG_PASSWORD
PGDATABASE=$PG_DB
EOF
    chmod 600 "$CREDENTIALS_FILE"
  fi

  echo "============================================="
  echo "✅ PostgreSQL المحلي جاهز ومؤمّن للمشروع"
  echo "============================================="
  echo "الإعدادات الحالية:"
  echo "  PGHOST=$PG_HOST"
  echo "  PGPORT=$PG_PORT"
  echo "  PGUSER=$PG_USER (NOSUPERUSER)"
  echo "  PGDATABASE=$PG_DB"
  if [[ "$GENERATED_PASSWORD" -eq 1 ]]; then
    echo "  🔐 تم حفظ كلمة المرور العشوائية في $CREDENTIALS_FILE (صلاحية 600) — انقلها إلى .env واحذف الملف بعدها."
  fi
  echo ""
  echo "لاستعمال الخادم المركزي:"
  echo "  node central-server.js"
  echo "============================================="
}

main "$@"
