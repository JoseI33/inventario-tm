-- Control TM | Fase 1. Ejecutar completo en una conexion nueva.
-- No contiene credenciales. El rol tecnico nace sin inicio de sesion.
BEGIN;
SET LOCAL search_path = pg_catalog, public, pg_temp;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '45s';
DO $$
BEGIN
  IF current_database() <> 'tmroldan_prueba' THEN
    RAISE EXCEPTION 'Destino no autorizado';
  END IF;
END $$;

LOCK TABLE public.usuarios_sistema, public.roles, public.permisos,
  public.rol_permisos, public.empresas_sistema IN ACCESS EXCLUSIVE MODE NOWAIT;

-- Hacer transaccionales tambien los avances de estas secuencias durante el ensayo.
DO $$
DECLARE t text; sec regclass; siguiente bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles','permisos'] LOOP
    sec:=pg_get_serial_sequence('public.'||t,'id')::regclass;
    EXECUTE format('SELECT last_value + is_called::int FROM %s',sec) INTO siguiente;
    EXECUTE format('ALTER SEQUENCE %s RESTART WITH %s',sec,siguiente);
  END LOOP;
END $$;

CREATE TEMP TABLE originales ON COMMIT DROP AS
SELECT 'usuarios_sistema' tabla, to_jsonb(u) datos FROM public.usuarios_sistema u
UNION ALL SELECT 'roles',to_jsonb(r) FROM public.roles r
UNION ALL SELECT 'permisos',to_jsonb(p) FROM public.permisos p
UNION ALL SELECT 'rol_permisos',to_jsonb(rp) FROM public.rol_permisos rp
UNION ALL SELECT 'empresas_sistema',to_jsonb(e) FROM public.empresas_sistema e;

ALTER TABLE public.roles
  ADD activo boolean NOT NULL DEFAULT true,
  ADD revision_admin bigint NOT NULL DEFAULT 0;
INSERT INTO public.roles(codigo,nombre) VALUES ('GENERAL','General'),('OPERATIVO','Operativo');
-- No deshabilitar perfiles con usuarios existentes.
UPDATE public.roles r SET activo=false
WHERE codigo IN ('ADMIN_GERENCIAL','SUPERVISOR','MECANICO','DEPOSITO','COMPRAS')
  AND NOT EXISTS (SELECT FROM public.usuarios_sistema WHERE rol_id=r.id);

ALTER TABLE public.usuarios_sistema
  ALTER COLUMN activo SET NOT NULL,
  ALTER COLUMN email DROP NOT NULL,
  ADD apellido varchar(150),
  ADD nombre_usuario varchar(80),
  ADD puesto_trabajo varchar(150),
  ADD ultimo_acceso timestamptz,
  ADD password_actualizado_en timestamptz,
  ADD debe_cambiar_password boolean NOT NULL DEFAULT false,
  ADD bloqueado_hasta timestamptz,
  ADD actualizado_en timestamptz,
  ADD creado_por int REFERENCES public.usuarios_sistema(id) ON DELETE RESTRICT,
  ADD actualizado_por int REFERENCES public.usuarios_sistema(id) ON DELETE RESTRICT,
  ADD CHECK (email IS NOT NULL OR nombre_usuario IS NOT NULL),
  ADD CHECK (email IS NULL OR email ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
  ADD CHECK (nombre_usuario IS NULL OR nombre_usuario ~ '^[[:alnum:]_.-]+$'),
  ADD CHECK (nombre ~ '[^[:space:]]' AND password_hash ~ '[^[:space:]]'),
  ADD CHECK (apellido IS NULL OR apellido ~ '[^[:space:]]'),
  ADD CHECK (puesto_trabajo IS NULL OR puesto_trabajo ~ '[^[:space:]]');
-- El indice existente lower(email) y el @ exclusivo del correo separan identidades.
CREATE UNIQUE INDEX usuarios_sistema_login_unique ON public.usuarios_sistema(lower(nombre_usuario));

CREATE FUNCTION public.tm_rol_seguro() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.codigo IS DISTINCT FROM OLD.codigo OR NEW.id<>OLD.id THEN
    RAISE EXCEPTION 'Conservar identidad del rol' USING ERRCODE='23514';
  END IF;
  IF NOT NEW.activo AND (OLD.codigo='SUPERADMIN' OR EXISTS
      (SELECT FROM usuarios_sistema WHERE rol_id=OLD.id)) THEN
    RAISE EXCEPTION 'Rol protegido o asignado' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rol_seguro BEFORE UPDATE OR DELETE ON public.roles
FOR EACH ROW EXECUTE FUNCTION public.tm_rol_seguro();

CREATE FUNCTION public.tm_usuario_validar() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE perfil text;
BEGIN
  SELECT codigo INTO perfil FROM roles WHERE id=NEW.rol_id AND activo FOR SHARE;
  IF perfil IS NULL OR (perfil='SUPERADMIN' AND NEW.empresa_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Perfil inactivo o administrador fuera del alcance global' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.apellido IS NULL OR NEW.puesto_trabajo IS NULL OR NEW.creado_por IS NULL THEN
      RAISE EXCEPTION 'Alta incompleta' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (SELECT FROM usuarios_sistema u JOIN roles r ON r.id=u.rol_id
        WHERE u.id=NEW.creado_por AND r.codigo='SUPERADMIN' AND u.activo AND r.activo
          AND (u.bloqueado_hasta IS NULL OR u.bloqueado_hasta<=clock_timestamp())) THEN
      RAISE EXCEPTION 'Se requiere administrador para el alta' USING ERRCODE='23514';
    END IF;
    NEW.creado_en:=clock_timestamp();
    NEW.password_actualizado_en:=clock_timestamp();
    NEW.actualizado_por:=NEW.creado_por;
  ELSE
    IF ROW(NEW.id,NEW.creado_por,NEW.creado_en) IS DISTINCT FROM ROW(OLD.id,OLD.creado_por,OLD.creado_en)
       OR (OLD.apellido IS NOT NULL AND NEW.apellido IS NULL)
       OR (OLD.puesto_trabajo IS NOT NULL AND NEW.puesto_trabajo IS NULL) THEN
      RAISE EXCEPTION 'No se puede alterar la identidad o borrar datos requeridos' USING ERRCODE='23514';
    END IF;
    IF NEW.actualizado_por IS NULL THEN
      RAISE EXCEPTION 'Indicar responsable de la modificacion' USING ERRCODE='23514';
    END IF;
    NEW.password_actualizado_en:=CASE WHEN NEW.password_hash IS DISTINCT FROM OLD.password_hash
      THEN clock_timestamp() ELSE OLD.password_actualizado_en END;
  END IF;
  NEW.actualizado_en:=clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER usuario_validar BEFORE INSERT OR UPDATE ON public.usuarios_sistema
FOR EACH ROW EXECUTE FUNCTION public.tm_usuario_validar();

-- Serializar las bajas mediante escritura de la misma fila. En aislamiento
-- repetible una carrera produce error de serializacion en lugar de dos bajas.
CREATE FUNCTION public.tm_ultimo_admin() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE perfil int;
BEGIN
  UPDATE roles SET revision_admin=revision_admin+1
    WHERE codigo='SUPERADMIN' AND activo RETURNING id INTO perfil;
  IF NOT EXISTS (SELECT FROM usuarios_sistema WHERE rol_id=perfil AND activo
      AND empresa_id IS NULL AND (bloqueado_hasta IS NULL OR bloqueado_hasta<=clock_timestamp())) THEN
    RAISE EXCEPTION 'Debe quedar un SUPERADMIN global habilitado' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER ultimo_admin AFTER DELETE OR UPDATE OF activo,rol_id,empresa_id,bloqueado_hasta
ON public.usuarios_sistema FOR EACH STATEMENT EXECUTE FUNCTION public.tm_ultimo_admin();
CREATE FUNCTION public.tm_impedir_borrado() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Borrado no permitido' USING ERRCODE='23514';
END $$;
CREATE TRIGGER proteger_usuarios BEFORE TRUNCATE ON public.usuarios_sistema
FOR EACH STATEMENT EXECUTE FUNCTION public.tm_impedir_borrado();

ALTER TABLE public.permisos ADD clase text NOT NULL DEFAULT 'ADMINISTRATIVO'
  CHECK (clase IN ('OPERATIVO','ADMINISTRATIVO'));
-- Solo permisos enumerados reciben asignacion inicial.
CREATE TEMP TABLE politica(codigo text PRIMARY KEY, modulo text, accion text, perfil text
  NOT NULL CHECK (perfil IN ('SUPERADMIN','GENERAL','OPERATIVO'))) ON COMMIT DROP;
INSERT INTO politica VALUES
('DASHBOARD_VER','DASHBOARD','VER','OPERATIVO'),
('EQUIPOS_ACTIVOS_VER','EQUIPOS_ACTIVOS','VER','OPERATIVO'),
('INVENTARIO_MAQUINAS_VER','INVENTARIO_MAQUINAS','VER','OPERATIVO'),
('FLOTA_VER','FLOTA','VER','OPERATIVO'),
('EQUIPO_MANTENIMIENTO_VER','EQUIPO_MANTENIMIENTO','VER','OPERATIVO'),
('PENDIENTES_VER','PENDIENTES','VER','OPERATIVO'),
('INFORMES_VER','INFORMES','VER','GENERAL'),
('HISTORIAL_EQUIPOS_VER','HISTORIAL_EQUIPOS','VER','GENERAL'),
('CONFIGURACION_INTERNA_VER','CONFIGURACION_INTERNA','VER','SUPERADMIN'),
('USUARIOS_VER','USUARIOS','VER','SUPERADMIN'),
('EQUIPOS_ACTIVOS_CREAR','EQUIPOS_ACTIVOS','CREAR','GENERAL'),
('EQUIPOS_ACTIVOS_EDITAR','EQUIPOS_ACTIVOS','EDITAR','OPERATIVO'),
('EQUIPOS_ACTIVOS_HOROMETRO','EQUIPOS_ACTIVOS','HOROMETRO','OPERATIVO'),
('INVENTARIO_MAQUINAS_CREAR','INVENTARIO_MAQUINAS','CREAR','GENERAL'),
('INVENTARIO_MAQUINAS_EDITAR','INVENTARIO_MAQUINAS','EDITAR','OPERATIVO'),
('FLOTA_CREAR','FLOTA','CREAR','GENERAL'),
('FLOTA_EDITAR','FLOTA','EDITAR','OPERATIVO'),
('FLOTA_LECTURA','FLOTA','LECTURA','OPERATIVO'),
('MANTENIMIENTO_REGISTRAR','MANTENIMIENTO','REGISTRAR','OPERATIVO'),
('MANTENIMIENTO_EDITAR','MANTENIMIENTO','EDITAR','OPERATIVO'),
('PENDIENTES_CREAR','PENDIENTES','CREAR','OPERATIVO'),
('PENDIENTES_EDITAR','PENDIENTES','EDITAR','OPERATIVO'),
('PENDIENTES_FINALIZAR','PENDIENTES','FINALIZAR','OPERATIVO'),
('INFORMES_CREAR','INFORMES','CREAR','GENERAL'),
('INFORMES_EDITAR','INFORMES','EDITAR','GENERAL'),
('MANTENIMIENTO_CONFIGURAR','MANTENIMIENTO','CONFIGURAR','GENERAL'),
('HOROMETROS_VER','HOROMETROS','VER','OPERATIVO'),
('FLOTA_MANTENIMIENTO','FLOTA','MANTENIMIENTO','OPERATIVO'),
('UBICACIONES_VER','UBICACIONES','VER','OPERATIVO'),
('UBICACIONES_CREAR','UBICACIONES','CREAR','OPERATIVO'),
('MOVIMIENTOS_SALIDA','MOVIMIENTOS','SALIDA','OPERATIVO'),
('MOVIMIENTOS_REGRESO','MOVIMIENTOS','REGRESO','OPERATIVO'),
('MOVIMIENTOS_VER','MOVIMIENTOS','VER','OPERATIVO'),
('MOVIMIENTOS_REUBICAR','MOVIMIENTOS','REUBICAR','OPERATIVO'),
('RELEVAMIENTO_VER','RELEVAMIENTO','VER','OPERATIVO'),
('RELEVAMIENTO_ABRIR','RELEVAMIENTO','ABRIR','OPERATIVO'),
('RELEVAMIENTO_GUARDAR','RELEVAMIENTO','GUARDAR','OPERATIVO'),
('RELEVAMIENTO_INGRESAR','RELEVAMIENTO','INGRESAR','OPERATIVO'),
('RELEVAMIENTO_REPORTE','RELEVAMIENTO','REPORTE','OPERATIVO'),
('IMPLEMENTOS_VER','IMPLEMENTOS','VER','OPERATIVO'),
('IMPLEMENTOS_HISTORIAL','IMPLEMENTOS','HISTORIAL','OPERATIVO'),
('IMPLEMENTOS_CREAR','IMPLEMENTOS','CREAR','OPERATIVO'),
('IMPLEMENTOS_EDITAR','IMPLEMENTOS','EDITAR','OPERATIVO'),
('IMPLEMENTOS_REPORTE','IMPLEMENTOS','REPORTE','OPERATIVO'),
('USUARIOS_ADMINISTRAR','USUARIOS','ADMINISTRAR','SUPERADMIN'),
('ROLES_ADMINISTRAR','ROLES','ADMINISTRAR','SUPERADMIN'),
('AUTORIZACIONES_ADMINISTRAR','AUTORIZACIONES','ADMINISTRAR','SUPERADMIN'),
('AUDITORIA_VER','AUDITORIA','VER','SUPERADMIN'),
('SESIONES_ADMINISTRAR','SESIONES','ADMINISTRAR','SUPERADMIN'),
('EMPRESA_CONFIGURAR','EMPRESA','CONFIGURAR','SUPERADMIN'),
('RESPALDOS_ADMINISTRAR','RESPALDOS','ADMINISTRAR','SUPERADMIN'),
('SEGURIDAD_CONFIGURAR','SEGURIDAD','CONFIGURAR','SUPERADMIN');

UPDATE public.permisos p SET clase='OPERATIVO' FROM politica f
WHERE f.codigo=p.codigo AND f.perfil<>'SUPERADMIN';
INSERT INTO public.permisos(codigo,modulo,accion,clase)
SELECT codigo,modulo,accion,CASE perfil WHEN 'SUPERADMIN' THEN 'ADMINISTRATIVO' ELSE 'OPERATIVO' END
FROM politica f WHERE NOT EXISTS(SELECT FROM public.permisos p WHERE p.codigo=f.codigo);
INSERT INTO public.rol_permisos(rol_id,permiso_id)
SELECT r.id,p.id FROM public.roles r CROSS JOIN politica f JOIN public.permisos p ON p.codigo=f.codigo
WHERE r.codigo='SUPERADMIN' OR (r.codigo='GENERAL' AND f.perfil<>'SUPERADMIN')
   OR (r.codigo='OPERATIVO' AND f.perfil='OPERATIVO')
ON CONFLICT DO NOTHING;

CREATE TABLE public.operacion_permisos(
  metodo text NOT NULL, ruta text NOT NULL, permiso_codigo varchar(100) NOT NULL REFERENCES public.permisos(codigo),
  PRIMARY KEY(metodo,ruta)
);
INSERT INTO public.operacion_permisos VALUES
('GET','/equipos-activos','EQUIPOS_ACTIVOS_VER'),
('GET','/equipos','INVENTARIO_MAQUINAS_VER'),
('GET','/equipos-inactivos','INVENTARIO_MAQUINAS_VER'),
('GET','/flota/:id/lecturas','FLOTA_VER'),
('GET','/flota/alertas','FLOTA_VER'),
('GET','/flota/:id/mantenimientos','FLOTA_VER'),
('GET','/services','EQUIPO_MANTENIMIENTO_VER'),
('GET','/equipos/:interno/plan-mantenimiento','EQUIPO_MANTENIMIENTO_VER'),
('GET','/equipos/id/:equipoId/plan-mantenimiento','EQUIPO_MANTENIMIENTO_VER'),
('GET','/equipos/:interno/mantenimientos','EQUIPO_MANTENIMIENTO_VER'),
('GET','/equipos/id/:equipoId/mantenimientos','EQUIPO_MANTENIMIENTO_VER'),
('GET','/planes-mantenimiento','EQUIPO_MANTENIMIENTO_VER'),
('GET','/planes-mantenimiento/:id/componentes','EQUIPO_MANTENIMIENTO_VER'),
('GET','/equipos/:interno/filtros-especiales','EQUIPO_MANTENIMIENTO_VER'),
('GET','/componentes/buscar','EQUIPO_MANTENIMIENTO_VER'),
('GET','/pendientes','PENDIENTES_VER'),
('GET','/pendientes-finalizados','PENDIENTES_VER'),
('GET','/equipos/:interno/historial-trabajo','HISTORIAL_EQUIPOS_VER'),
('GET','/historial-equipos','HISTORIAL_EQUIPOS_VER'),
('POST','/contratos','EQUIPOS_ACTIVOS_EDITAR'),
('PUT','/equipos/:interno/horometro','EQUIPOS_ACTIVOS_HOROMETRO'),
('PUT','/equipos/id/:equipoId/horometro','EQUIPOS_ACTIVOS_HOROMETRO'),
('POST','/equipos','INVENTARIO_MAQUINAS_CREAR'),
('PUT','/equipos/id/:equipoId/dar-de-baja','INVENTARIO_MAQUINAS_EDITAR'),
('PUT','/flota/mantenimientos/:id','FLOTA_EDITAR'),
('POST','/flota/:id/lecturas','FLOTA_LECTURA'),
('POST','/equipos/:interno/mantenimientos','MANTENIMIENTO_REGISTRAR'),
('POST','/equipos/:interno/services','MANTENIMIENTO_REGISTRAR'),
('POST','/equipos/:interno/service-completo','MANTENIMIENTO_REGISTRAR'),
('POST','/pendientes','PENDIENTES_CREAR'),
('PUT','/pendientes/:id/en-proceso','PENDIENTES_EDITAR'),
('PUT','/pendientes/:id/finalizar','PENDIENTES_FINALIZAR'),
('POST','/informes-tecnicos','INFORMES_CREAR'),
('PUT','/equipos/:interno/plan-mantenimiento','MANTENIMIENTO_CONFIGURAR'),
('PUT','/equipos/id/:equipoId/plan-mantenimiento','MANTENIMIENTO_CONFIGURAR'),
('GET','/equipos/:interno/horometros','HOROMETROS_VER'),
('GET','/equipos/id/:equipoId/horometros','HOROMETROS_VER'),
('GET','/equipos/:interno/ultimos-horometros','HOROMETROS_VER'),
('POST','/flota/:id/mantenimientos','FLOTA_MANTENIMIENTO'),
('GET','/ubicaciones','UBICACIONES_VER'),
('GET','/distancia-traslado/:ubicacionId','UBICACIONES_VER'),
('POST','/ubicaciones','UBICACIONES_CREAR'),
('POST','/equipos/:id/salida-castillo','MOVIMIENTOS_SALIDA'),
('POST','/equipos/id/:equipoId/salida','MOVIMIENTOS_SALIDA'),
('PATCH','/equipos/:id/regreso-castillo','MOVIMIENTOS_REGRESO'),
('PATCH','/equipos/id/:equipoId/regreso','MOVIMIENTOS_REGRESO'),
('GET','/movimientos-equipos/pendientes','MOVIMIENTOS_VER'),
('PATCH','/equipos/id/:equipoId/ubicacion-interna','MOVIMIENTOS_REUBICAR'),
('GET','/relevamientos/taller/equipos','RELEVAMIENTO_VER'),
('GET','/relevamientos/semanales/:semanaId/detalles','RELEVAMIENTO_VER'),
('GET','/relevamientos/semanales/:semanaId/observaciones-anteriores','RELEVAMIENTO_VER'),
('GET','/relevamientos/taller/equipos-disponibles','RELEVAMIENTO_VER'),
('POST','/relevamientos/semanales','RELEVAMIENTO_ABRIR'),
('PUT','/relevamientos/semanales/:semanaId/equipos/:equipoId','RELEVAMIENTO_GUARDAR'),
('POST','/relevamientos/taller/ingresos','RELEVAMIENTO_INGRESAR'),
('GET','/relevamientos/semanales/:semanaId/reporte','RELEVAMIENTO_REPORTE'),
('GET','/implementos','IMPLEMENTOS_VER'),
('GET','/implementos/maquinarias','IMPLEMENTOS_VER'),
('GET','/implementos/:id/historial','IMPLEMENTOS_HISTORIAL'),
('POST','/implementos','IMPLEMENTOS_CREAR'),
('PUT','/implementos/:id','IMPLEMENTOS_EDITAR');

CREATE TRIGGER preservar_clase BEFORE UPDATE OF clase,codigo,modulo,accion,id ON public.permisos
FOR EACH ROW EXECUTE FUNCTION public.tm_impedir_borrado();
CREATE FUNCTION public.tm_asignar_rol() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM permisos p, roles r WHERE p.id=NEW.permiso_id AND r.id=NEW.rol_id
      AND r.activo AND (p.clase='OPERATIVO' OR r.codigo='SUPERADMIN')) THEN
    RAISE EXCEPTION 'Asignacion de rol no permitida' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asignar_rol BEFORE INSERT OR UPDATE ON public.rol_permisos
FOR EACH ROW EXECUTE FUNCTION public.tm_asignar_rol();

CREATE TABLE public.usuario_permisos(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id int NOT NULL REFERENCES public.usuarios_sistema,
  permiso_id int NOT NULL REFERENCES public.permisos,
  efecto text NOT NULL CHECK(efecto IN ('AUTORIZAR','RESTRINGIR')),
  inicio timestamptz NOT NULL DEFAULT statement_timestamp(),
  vencimiento timestamptz,
  motivo text NOT NULL CHECK(motivo ~ '[^[:space:]]'),
  otorgado_por int NOT NULL REFERENCES public.usuarios_sistema,
  otorgado_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  revocado_por int REFERENCES public.usuarios_sistema,
  revocado_en timestamptz,
  motivo_revocacion text,
  CHECK (isfinite(inicio) AND (vencimiento IS NULL OR (isfinite(vencimiento) AND vencimiento>inicio))),
  CHECK ((revocado_por IS NULL AND revocado_en IS NULL AND motivo_revocacion IS NULL)
    OR (revocado_por IS NOT NULL AND revocado_en IS NOT NULL AND revocado_en>=otorgado_en
      AND motivo_revocacion IS NOT NULL AND motivo_revocacion ~ '[^[:space:]]'))
);
CREATE INDEX usuario_permisos_vigentes ON public.usuario_permisos(usuario_id,permiso_id,inicio)
WHERE revocado_en IS NULL;

CREATE FUNCTION public.tm_autorizacion() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor int;
BEGIN
  IF TG_OP='INSERT' THEN
    actor:=NEW.otorgado_por;
    NEW.otorgado_en:=clock_timestamp();
    IF NEW.revocado_por IS NOT NULL OR NEW.vencimiento<=NEW.otorgado_en
       OR NOT EXISTS (SELECT FROM permisos WHERE id=NEW.permiso_id AND clase='OPERATIVO')
       OR NOT EXISTS (SELECT FROM usuarios_sistema u JOIN roles r ON r.id=u.rol_id
          WHERE u.id=NEW.usuario_id AND r.codigo IN ('GENERAL','OPERATIVO') AND r.activo AND u.activo FOR SHARE) THEN
      RAISE EXCEPTION 'Autorizacion invalida' USING ERRCODE='23514';
    END IF;
  ELSE
    actor:=NEW.revocado_por;
    IF OLD.revocado_en IS NOT NULL OR NEW.revocado_en IS NOT NULL OR
       (to_jsonb(NEW)-'revocado_por'-'motivo_revocacion') IS DISTINCT FROM
       (to_jsonb(OLD)-'revocado_por'-'motivo_revocacion') THEN
      RAISE EXCEPTION 'Solo se permite revocar una vez' USING ERRCODE='23514';
    END IF;
    NEW.revocado_en:=clock_timestamp();
  END IF;
  IF NOT EXISTS (SELECT FROM usuarios_sistema u JOIN roles r ON r.id=u.rol_id
    WHERE u.id=actor AND u.activo AND r.codigo='SUPERADMIN' AND r.activo AND u.empresa_id IS NULL
    AND (u.bloqueado_hasta IS NULL OR u.bloqueado_hasta<=clock_timestamp()) FOR SHARE) THEN
    RAISE EXCEPTION 'Se requiere administrador habilitado' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER autorizar BEFORE INSERT OR UPDATE ON public.usuario_permisos
FOR EACH ROW EXECUTE FUNCTION public.tm_autorizacion();
CREATE TRIGGER historial_seguro BEFORE DELETE OR TRUNCATE ON public.usuario_permisos
FOR EACH STATEMENT EXECUTE FUNCTION public.tm_impedir_borrado();

CREATE VIEW public.permisos_efectivos AS
SELECT u.id usuario_id,p.id permiso_id,p.codigo
FROM public.usuarios_sistema u JOIN public.roles r ON r.id=u.rol_id
LEFT JOIN public.empresas_sistema e ON e.id=u.empresa_id
CROSS JOIN public.permisos p
LEFT JOIN public.rol_permisos rp ON rp.rol_id=r.id AND rp.permiso_id=p.id
LEFT JOIN LATERAL (
  SELECT bool_or(efecto='RESTRINGIR') denegar,bool_or(efecto='AUTORIZAR') otorgar
  FROM public.usuario_permisos a WHERE a.usuario_id=u.id AND a.permiso_id=p.id
    AND a.revocado_en IS NULL AND a.inicio<=statement_timestamp()
    AND (a.vencimiento IS NULL OR a.vencimiento>statement_timestamp())
) x ON true
WHERE u.activo AND r.activo AND (u.empresa_id IS NULL OR e.activo)
  AND (u.bloqueado_hasta IS NULL OR u.bloqueado_hasta<=statement_timestamp())
  AND ((r.codigo='SUPERADMIN' AND rp.permiso_id IS NOT NULL)
    OR (r.codigo IN ('GENERAL','OPERATIVO') AND p.clase='OPERATIVO'
      AND x.denegar IS NOT TRUE AND (rp.permiso_id IS NOT NULL OR x.otorgar)));

-- Rol compartido por el cluster. No habilitar LOGIN sin aislamiento previo.
CREATE ROLE control_tm_app_prueba NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE tmroldan_prueba TO control_tm_app_prueba;
GRANT USAGE ON SCHEMA public TO control_tm_app_prueba;
GRANT SELECT ON public.roles,public.permisos,public.rol_permisos,
 public.operacion_permisos,public.permisos_efectivos TO control_tm_app_prueba;
GRANT SELECT(id,nombre,email,nombre_usuario,password_hash,activo,empresa_id,rol_id,
 bloqueado_hasta,debe_cambiar_password) ON public.usuarios_sistema TO control_tm_app_prueba;
GRANT SELECT(id,activo) ON public.empresas_sistema TO control_tm_app_prueba;
GRANT SELECT ON public.equipos,
 public.componentes_mantenimiento,public.contratos_equipos,
 public.equipo_componentes_excepciones,public.flota_lecturas,public.flota_mantenimientos,
 public.horometros,public.implementos,public.implementos_historial,public.mantenimientos,
 public.movimientos_equipos,public.pendientes,public.plan_componentes,public.planes_mantenimiento,
 public.relevamientos_detalle,public.relevamientos_semanales,public.service_componentes,
 public.services,public.ubicaciones TO control_tm_app_prueba;
GRANT INSERT ON public.equipos,public.horometros,public.services,public.mantenimientos,
 public.flota_lecturas,public.flota_mantenimientos,public.contratos_equipos,
 public.service_componentes,public.informes_tecnicos,public.informe_repuestos,
 public.ubicaciones,public.pendientes,public.movimientos_equipos,public.implementos,
 public.implementos_historial,public.relevamientos_detalle,public.relevamientos_semanales
 TO control_tm_app_prueba;
GRANT SELECT ON public.informes_tecnicos TO control_tm_app_prueba;
GRANT UPDATE ON public.equipos,public.contratos_equipos,public.flota_mantenimientos,
 public.movimientos_equipos,public.pendientes,public.implementos,public.relevamientos_detalle
 TO control_tm_app_prueba;

DO $$
DECLARE sec regclass;
BEGIN
  FOR sec IN SELECT pg_get_serial_sequence(format('public.%I',relname),'id')::regclass
     FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
       AND has_table_privilege('control_tm_app_prueba',oid,'INSERT')
       AND EXISTS(SELECT FROM pg_attribute WHERE attrelid=pg_class.oid AND attname='id')
  LOOP
    IF sec IS NOT NULL THEN
      EXECUTE format('GRANT USAGE ON SEQUENCE %s TO control_tm_app_prueba',sec);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE t text; cambio boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['usuarios_sistema','roles','permisos','rol_permisos','empresas_sistema'] LOOP
    EXECUTE format('SELECT EXISTS(SELECT FROM pg_temp.originales o WHERE o.tabla=$1
      AND NOT EXISTS(SELECT FROM public.%I r WHERE to_jsonb(r) @> o.datos))',t) INTO cambio USING t;
    IF cambio THEN RAISE EXCEPTION 'Datos originales alterados: %',t; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM usuarios_sistema u JOIN roles r ON u.rol_id=r.id
      WHERE r.codigo='SUPERADMIN' AND u.activo AND r.activo AND u.empresa_id IS NULL AND u.bloqueado_hasta IS NULL)
     OR (SELECT count(*) FROM operacion_permisos)<>61
     OR EXISTS (SELECT FROM rol_permisos rp JOIN roles r ON r.id=rp.rol_id
       JOIN permisos p ON p.id=rp.permiso_id WHERE p.clase='ADMINISTRATIVO' AND r.codigo<>'SUPERADMIN')
     OR EXISTS (SELECT FROM pg_auth_members WHERE member='control_tm_app_prueba'::regrole
       OR roleid='control_tm_app_prueba'::regrole)
     OR has_schema_privilege('control_tm_app_prueba','public','CREATE')
     OR has_database_privilege('control_tm_app_prueba',current_database(),'CREATE')
  THEN RAISE EXCEPTION 'Fallo el control de integridad'; END IF;
END $$;
COMMIT;
