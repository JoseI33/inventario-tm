-- Control TM | Implementos Fase 2 | Solo tmroldan, desde Fase 1.
-- Ejecutar completo en una conexion nueva tras validar el respaldo.
-- Ante cualquier error ejecutar ROLLBACK en esa misma conexion.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;

DO $guardia$
DECLARE
  tablas text;
BEGIN
  IF current_database() <> 'tmroldan' THEN
    RAISE EXCEPTION 'Destino no autorizado: %', current_database();
  END IF;
  -- Impedir escrituras de la aplicacion hasta cerrar la transaccion.
  SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename)
    INTO tablas FROM pg_tables WHERE schemaname = 'public';
  EXECUTE 'LOCK TABLE ' || tablas || ' IN SHARE MODE NOWAIT';
END;
$guardia$;

LOCK TABLE public.implementos IN ACCESS EXCLUSIVE MODE NOWAIT;

-- Conservar el caso heredado sin asignar maquinaria.
DO $origen$
BEGIN
  IF NOT (SELECT count(*) = 4
          AND count(*) FILTER (WHERE estado = 'DISPONIBLE') = 3
          AND count(*) FILTER (WHERE id = 3 AND interno = '04' AND estado = 'EN_USO') = 1
          FROM public.implementos) THEN
    RAISE EXCEPTION 'Los implementos no coinciden con el respaldo revisado';
  END IF;
END;
$origen$;

CREATE TEMP TABLE tm_implementos_originales ON COMMIT DROP AS
SELECT i.id, to_jsonb(i) AS datos FROM public.implementos AS i;

-- La FK compuesta también impide reclasificar una máquina vinculada como FLOTA.
-- El índice es necesario para referenciar ambas columnas desde la FK.
CREATE UNIQUE INDEX equipos_id_categoria_implementos_uq ON public.equipos(id, categoria);

ALTER TABLE public.implementos
  ADD COLUMN equipo_asignado_id integer,
  ADD COLUMN categoria_asignada varchar(20) GENERATED ALWAYS AS
    (CASE WHEN equipo_asignado_id IS NOT NULL THEN 'MAQUINARIA' END) STORED,
  ADD COLUMN motivo_falla text,
  ADD COLUMN trabajo_reparacion text,
  ADD COLUMN fecha_reparacion date,
  ADD CONSTRAINT implementos_equipo_asignado_fk
    FOREIGN KEY (equipo_asignado_id, categoria_asignada)
    REFERENCES public.equipos(id, categoria) MATCH FULL ON UPDATE RESTRICT ON DELETE RESTRICT,
  DROP CONSTRAINT implementos_estado_valido;

ALTER TABLE public.implementos
  ADD CONSTRAINT implementos_estado_valido CHECK (
    estado IS NOT NULL AND estado IN
      ('DISPONIBLE','EN_USO','EN_REPARACION','REPARADO','FUERA_DE_SERVICIO')
  ),
  ADD CONSTRAINT implementos_vinculo_valido CHECK (
    (estado = 'EN_USO' AND (equipo_asignado_id IS NOT NULL OR (id = 3 AND interno IS NOT DISTINCT FROM '04')))
    OR (estado <> 'EN_USO' AND equipo_asignado_id IS NULL)
  ),
  ADD CONSTRAINT implementos_reparacion_valida CHECK (
    (estado = 'EN_REPARACION' AND motivo_falla IS NOT NULL
      AND motivo_falla ~ '[^[:space:]]'
      AND trabajo_reparacion IS NULL AND fecha_reparacion IS NULL)
    OR (estado = 'REPARADO' AND motivo_falla IS NOT NULL
      AND motivo_falla ~ '[^[:space:]]' AND trabajo_reparacion IS NOT NULL
      AND trabajo_reparacion ~ '[^[:space:]]' AND fecha_reparacion IS NOT NULL)
    OR (estado NOT IN ('EN_REPARACION','REPARADO')
      AND motivo_falla IS NULL AND trabajo_reparacion IS NULL AND fecha_reparacion IS NULL)
  );

CREATE INDEX idx_implementos_equipo_asignado ON public.implementos(equipo_asignado_id);

CREATE TABLE public.implementos_historial (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  implemento_id integer NOT NULL REFERENCES public.implementos(id) ON DELETE RESTRICT,
  accion varchar(20) NOT NULL CHECK (accion IN ('INICIAL','ALTA','CAMBIO')),
  estado_anterior varchar(30),
  estado_nuevo varchar(30) NOT NULL,
  equipo_anterior_id integer REFERENCES public.equipos(id) ON DELETE RESTRICT,
  equipo_nuevo_id integer REFERENCES public.equipos(id) ON DELETE RESTRICT,
  motivo_falla text,
  trabajo_reparacion text,
  fecha_reparacion date,
  registrado_en timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX idx_implementos_historial_implemento
  ON public.implementos_historial(implemento_id, registrado_en DESC, id DESC);

-- Captura de la situación observada, sin atribuirle la fecha de alta.
INSERT INTO public.implementos_historial
  (implemento_id, accion, estado_nuevo, registrado_en)
SELECT id, 'INICIAL', estado, statement_timestamp()
FROM public.implementos;

-- El backend solo escribe en implementos. Cada evento pertenece a la misma
-- transacción que el cambio. El rol de la aplicación necesita permiso de inserción
-- en el historial. Evitar concederle permisos para editar o borrar eventos.
CREATE FUNCTION public.tm_implementos_movimiento() RETURNS trigger
LANGUAGE plpgsql AS $movimiento$
DECLARE
  anterior varchar(30);
  equipo_previo integer;
BEGIN
  -- El CHECK admite la fila restaurada. Solo una edición de observaciones
  -- puede conservarla sin equipo. El PUT también actualiza actualizado_en.
  IF NEW.estado = 'EN_USO' AND NEW.equipo_asignado_id IS NULL THEN
    IF TG_OP = 'UPDATE' THEN
      IF OLD.id = 3 AND OLD.estado = 'EN_USO' AND OLD.equipo_asignado_id IS NULL
         AND OLD.observaciones IS DISTINCT FROM NEW.observaciones
         AND (to_jsonb(OLD) - 'observaciones' - 'actualizado_en')
           = (to_jsonb(NEW) - 'observaciones' - 'actualizado_en') THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'En uso requiere una maquinaria vinculada';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    anterior := OLD.estado;
    equipo_previo := OLD.equipo_asignado_id;
    IF ROW(OLD.estado, OLD.equipo_asignado_id, OLD.motivo_falla,
           OLD.trabajo_reparacion, OLD.fecha_reparacion)
       IS NOT DISTINCT FROM
       ROW(NEW.estado, NEW.equipo_asignado_id, NEW.motivo_falla,
           NEW.trabajo_reparacion, NEW.fecha_reparacion) THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Cada REPARADO deja una copia completa. Al limpiar los campos para
  -- DISPONIBLE se agrega otro evento sin sobrescribir reparaciones previas.
  INSERT INTO public.implementos_historial
    (implemento_id, accion, estado_anterior, estado_nuevo,
     equipo_anterior_id, equipo_nuevo_id, motivo_falla,
     trabajo_reparacion, fecha_reparacion)
  VALUES
    (NEW.id, CASE WHEN TG_OP = 'INSERT' THEN 'ALTA' ELSE 'CAMBIO' END,
     anterior, NEW.estado, equipo_previo, NEW.equipo_asignado_id,
     NEW.motivo_falla, NEW.trabajo_reparacion, NEW.fecha_reparacion);
  RETURN NEW;
END;
$movimiento$;

CREATE TRIGGER tm_implementos_registrar_movimiento
AFTER INSERT OR UPDATE ON public.implementos
FOR EACH ROW EXECUTE FUNCTION public.tm_implementos_movimiento();

DO $verificacion$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_temp.tm_implementos_originales AS o
    FULL JOIN public.implementos AS i ON i.id = o.id
    WHERE o.id IS NULL OR i.id IS NULL OR NOT (to_jsonb(i) @> o.datos)
       OR i.equipo_asignado_id IS NOT NULL OR i.categoria_asignada IS NOT NULL
       OR i.motivo_falla IS NOT NULL OR i.trabajo_reparacion IS NOT NULL
       OR i.fecha_reparacion IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'La migración alteró los datos originales';
  END IF;

  IF (SELECT count(*) FROM public.implementos_historial) <> 4 OR EXISTS (
    SELECT 1 FROM public.implementos AS i
    WHERE NOT EXISTS (
      SELECT 1 FROM public.implementos_historial AS h
      WHERE h.implemento_id = i.id AND h.accion = 'INICIAL' AND h.estado_nuevo = i.estado
    )
  ) THEN
    RAISE EXCEPTION 'Se esperaba exactamente un evento inicial por implemento';
  END IF;
END;
$verificacion$;

DO $integridad$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid IN
      ('public.implementos'::regclass, 'public.implementos_historial'::regclass)
      AND NOT convalidated)
    OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.implementos'::regclass
      AND tgname = 'tm_implementos_registrar_movimiento' AND tgenabled = 'O'
      AND tgfoid = 'public.tm_implementos_movimiento()'::regprocedure)
  THEN
    RAISE EXCEPTION 'Restricciones o trigger sin validar';
  END IF;
END;
$integridad$;

COMMIT;
