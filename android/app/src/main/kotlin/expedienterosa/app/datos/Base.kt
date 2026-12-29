package expedienterosa.app.datos

import android.content.Context
import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Embedded
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Upsert
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteOpenHelper
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import expedienterosa.nucleo.EstadoEvento
import expedienterosa.nucleo.EstudioLocal
import expedienterosa.nucleo.EventoGuardado
import expedienterosa.nucleo.Ficha
import expedienterosa.nucleo.Paciente
import expedienterosa.nucleo.Visita
import kotlinx.coroutines.flow.Flow

// Las tablas son las clases del núcleo tal cual: si allá cambia un campo, Room pide la migración aquí.

@Entity(tableName = "ficha", primaryKeys = ["id"])
data class FilaFicha(@Embedded val paciente: Paciente, val version: Int, val fusionadaEn: String?, val firmaGuardada: Boolean) {
    constructor(f: Ficha) : this(f.paciente, f.version, f.fusionadaEn, f.firmaGuardada)
    fun ficha() = Ficha(paciente, version, fusionadaEn, firmaGuardada)
}

@Entity(tableName = "estudio", primaryKeys = ["id"], indices = [Index("pacienteId")])
data class FilaEstudio(@Embedded val estudio: EstudioLocal)

@Entity(tableName = "visita", primaryKeys = ["id"], indices = [Index("pacienteId")])
data class FilaVisita(@Embedded val visita: Visita)

/** La cola. `orden` lo pone SQLite y no se reutiliza: es el orden de captura. */
@Entity(tableName = "evento", indices = [Index("llave", unique = true), Index("estado", "orden")])
data class FilaEvento(
    @PrimaryKey(autoGenerate = true) val orden: Long,
    val llave: String, val json: String, val tipo: String, val pacienteId: String, val registroId: String?, val creado: Long,
    val estado: EstadoEvento, val confirmado: Long?, val conflictoId: String?, val motivo: String?, val reintentable: Boolean, val cuenta: String?,
    /** De lo guardado antes de tener esta columna no se sabe: cuenta como que ya salió. */
    @ColumnInfo(defaultValue = "1") val enviado: Boolean,
) {
    constructor(e: EventoGuardado) : this(
        e.orden, e.llave, e.json, e.tipo, e.pacienteId, e.registroId, e.creado, e.estado, e.confirmado, e.conflictoId, e.motivo, e.reintentable, e.cuenta, e.enviado,
    )
    fun evento() = EventoGuardado(llave, json, tipo, pacienteId, registroId, creado, orden, estado, confirmado, conflictoId, motivo, reintentable, cuenta, enviado)
}

@Entity(tableName = "ajuste")
data class FilaAjuste(@PrimaryKey val llave: String, @ColumnInfo(name = "valor") val valor: String)

@Dao
interface Tablas {
    @Insert fun agregar(e: FilaEvento)
    @Query("SELECT orden FROM evento WHERE llave = :llave") fun orden(llave: String): Long?
    @Query("DELETE FROM evento WHERE llave = :llave") fun quitar(llave: String)
    @Query("SELECT * FROM evento WHERE estado = 'PENDIENTE' AND orden > :despuesDe ORDER BY orden LIMIT :maximo") fun porMandar(maximo: Int, despuesDe: Long): List<FilaEvento>
    @Query("SELECT * FROM evento WHERE estado IN (:estados) ORDER BY orden") fun eventos(estados: List<EstadoEvento>): List<FilaEvento>
    @Query("UPDATE evento SET estado = :estado, confirmado = :confirmado, conflictoId = :conflictoId, motivo = :motivo, reintentable = :reintentable, enviado = :enviado WHERE llave = :llave")
    fun marcar(llave: String, estado: EstadoEvento, confirmado: Long?, conflictoId: String?, motivo: String?, reintentable: Boolean, enviado: Boolean)
    @Query("UPDATE evento SET estado = 'PENDIENTE', confirmado = NULL, conflictoId = NULL WHERE estado = 'CONFIRMADO'") fun reencolar()
    @Query("DELETE FROM evento WHERE estado = 'CONFIRMADO' AND confirmado < :antesDe") fun borrarConfirmados(antesDe: Long)

    @Query("SELECT * FROM ficha WHERE id = :id") fun ficha(id: String): FilaFicha?
    @Query("SELECT * FROM ficha") fun fichas(): List<FilaFicha>
    @Upsert fun poner(f: FilaFicha)
    @Query("UPDATE ficha SET fusionadaEn = NULL") fun olvidarUniones()
    @Query("DELETE FROM ficha WHERE id = :id") fun quitarFicha(id: String)
    @Upsert fun poner(e: FilaEstudio)
    @Query("SELECT * FROM estudio") fun estudios(): List<FilaEstudio>
    @Query("SELECT id FROM estudio") fun idsEstudio(): List<String>
    @Query("DELETE FROM estudio WHERE id = :id") fun quitarEstudio(id: String)
    @Upsert fun poner(v: FilaVisita)
    @Query("SELECT * FROM visita") fun visitas(): List<FilaVisita>
    @Query("SELECT * FROM visita WHERE pacienteId IN (:pacientes)") fun visitas(pacientes: List<String>): List<FilaVisita>
    @Query("SELECT id FROM visita") fun idsVisita(): List<String>
    @Query("DELETE FROM visita WHERE id = :id") fun quitarVisita(id: String)

    @Query("SELECT valor FROM ajuste WHERE llave = :llave") fun ajuste(llave: String): String?
    @Upsert fun poner(a: FilaAjuste)
    @Query("DELETE FROM ajuste WHERE llave = :llave") fun quitarAjuste(llave: String)
    @Query("SELECT * FROM ajuste") fun ajustes(): List<FilaAjuste>

    // Lo que ven las pantallas.
    @Query("SELECT * FROM ficha") fun verFichas(): Flow<List<FilaFicha>>
    @Query("SELECT * FROM estudio WHERE pacienteId IN (:pacientes) ORDER BY fecha DESC") fun verEstudios(pacientes: List<String>): Flow<List<FilaEstudio>>
    @Query("SELECT * FROM visita WHERE pacienteId IN (:pacientes) ORDER BY fecha DESC") fun verVisitas(pacientes: List<String>): Flow<List<FilaVisita>>
    /** Sin el JSON: la firma pesa y la pantalla no la usa. */
    @Query("SELECT llave, tipo, pacienteId, creado, estado, motivo, reintentable, conflictoId, cuenta FROM evento WHERE estado != 'CONFIRMADO' OR conflictoId IS NOT NULL ORDER BY orden")
    fun verCola(): Flow<List<EnCola>>
    @Query("SELECT * FROM ajuste") fun verAjustes(): Flow<List<FilaAjuste>>
}

/** Un registro que falta mandar, que no se pudo mandar o que espera a coordinación. */
data class EnCola(
    val llave: String, val tipo: String, val pacienteId: String, val creado: Long, val estado: EstadoEvento,
    val motivo: String?, val reintentable: Boolean, val conflictoId: String?, val cuenta: String?,
) {
    val falta get() = estado != EstadoEvento.CONFIRMADO
    /** El servidor ya la vio, o el teléfono no la puede leer, y no va a entrar sola. */
    val rechazada get() = falta && motivo != null
    /** Un alta que hay que corregir a mano. */
    val altaMala get() = tipo == "alta" && rechazada && !reintentable
    /** Solo la corrige la cuenta que la capturó. De lo guardado por la primera versión no se sabe cuál fue. */
    fun esDeOtra(login: String?) = altaMala && cuenta != null && cuenta != login
}

@Database(entities = [FilaFicha::class, FilaEstudio::class, FilaVisita::class, FilaEvento::class, FilaAjuste::class], version = 2)
abstract class Base : RoomDatabase() {
    abstract fun tablas(): Tablas

    companion object {
        const val ARCHIVO = "expediente.db"

        private val DE_1_A_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE evento ADD COLUMN cuenta TEXT")
                db.execSQL("ALTER TABLE evento ADD COLUMN enviado INTEGER NOT NULL DEFAULT 1")
                // Lo que el servidor ya rechazó en definitiva no entró: se puede corregir ahí mismo.
                db.execSQL("UPDATE evento SET enviado = 0 WHERE estado = 'PENDIENTE' AND reintentable = 0 AND motivo IS NOT NULL AND motivo <> 'error-interno'")
            }
        }

        /**
         * Sin migraciones destructivas. TRUNCATE y no WAL: así cada «Guardada» ya está en el disco
         * aunque se apague el teléfono en ese instante.
         */
        fun abrir(contexto: Context, archivo: String = ARCHIVO): Base =
            Room.databaseBuilder(contexto, Base::class.java, archivo)
                .setJournalMode(JournalMode.TRUNCATE)
                .openHelperFactory(SinBorrar)
                .addMigrations(DE_1_A_2)
                .build()
    }

    /** Android borra una base que cree dañada. Aquí trae capturas que no están en otro lado: se deja como está y la app avisa. */
    private object SinBorrar : SupportSQLiteOpenHelper.Factory {
        override fun create(configuration: SupportSQLiteOpenHelper.Configuration): SupportSQLiteOpenHelper {
            val de = configuration.callback
            val callback = object : SupportSQLiteOpenHelper.Callback(de.version) {
                override fun onConfigure(db: SupportSQLiteDatabase) = de.onConfigure(db)
                override fun onCreate(db: SupportSQLiteDatabase) = de.onCreate(db)
                override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = de.onUpgrade(db, oldVersion, newVersion)
                override fun onDowngrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = de.onDowngrade(db, oldVersion, newVersion)
                override fun onOpen(db: SupportSQLiteDatabase) {
                    // Sin esto lo decide cada fabricante. Vale para la única conexión que hay sin WAL.
                    db.execSQL("PRAGMA synchronous = FULL")
                    de.onOpen(db)
                }
                override fun onCorruption(db: SupportSQLiteDatabase) = Unit
            }
            return FrameworkSQLiteOpenHelperFactory().create(
                SupportSQLiteOpenHelper.Configuration.builder(configuration.context).name(configuration.name).callback(callback).build(),
            )
        }
    }
}
