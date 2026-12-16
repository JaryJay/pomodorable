// The Database type is generated from the schema (Supabase "generate TypeScript
// types"): regenerate it after changing supabase/migrations/ rather than
// editing it by hand. The two helpers at the end are short forms of the
// generated ones.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      pomodoros: {
        Row: {
          completed_at: string
          duration_ms: number
          id: string
          overtime_ms: number
          seq: number
          started_at: string | null
          task_id: number | null
          task_name: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          completed_at: string
          duration_ms: number
          id: string
          overtime_ms?: number
          seq?: number
          started_at?: string | null
          task_id?: number | null
          task_name?: string | null
          user_id?: string
        }
        Update: {
          completed_at?: string
          duration_ms?: number
          id?: string
          overtime_ms?: number
          seq?: number
          started_at?: string | null
          task_id?: number | null
          task_name?: string | null
          user_id?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          display_name: string | null
          id: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          id: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          id?: string
        }
        Relationships: []
      }
      purchases: {
        Row: {
          item_id: string
          price: number
          purchased_at: string
          seq: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          item_id: string
          price: number
          purchased_at?: string
          seq?: number
          user_id?: string
        }
        Update: {
          item_id?: string
          price?: number
          purchased_at?: string
          seq?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchases_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "shop_items"
            referencedColumns: ["id"]
          },
        ]
      }
      records: {
        Row: {
          fields: NonNullable<Json>
          id: string
          kind: string
          seq: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          fields: NonNullable<Json>
          id: string
          kind: string
          seq: number
          user_id?: string
        }
        Update: {
          fields?: NonNullable<Json>
          id?: string
          kind?: string
          seq?: number
          user_id?: string
        }
        Relationships: []
      }
      shop_config: {
        Row: {
          id: boolean
          price_growth: number
        }
        ComputedFields: never
        Insert: {
          id?: boolean
          price_growth: number
        }
        Update: {
          id?: boolean
          price_growth?: number
        }
        Relationships: []
      }
      shop_items: {
        Row: {
          id: string
          kind: string
          look: Json | null
          name: string
          price: number
          sort: number
        }
        ComputedFields: never
        Insert: {
          id: string
          kind: string
          look?: Json | null
          name: string
          price: number
          sort?: number
        }
        Update: {
          id?: string
          kind?: string
          look?: Json | null
          name?: string
          price?: number
          sort?: number
        }
        Relationships: []
      }
    }
    Views: {
      wallet: {
        Row: {
          coins: number | null
          xp: number | null
        }
        ComputedFields: never
        Relationships: []
      }
    }
    Functions: {
      buy_item: { Args: { item: string }; Returns: number }
      lock_sync: { Args: Record<PropertyKey, never>; Returns: string }
      merge_fields: { Args: { current: Json; incoming: Json }; Returns: Json }
      pull_changes: {
        Args: { after: number; max_rows?: number }
        Returns: Json
      }
      push_pomodoros: { Args: { rows: Json }; Returns: undefined }
      push_records: { Args: { rows: Json }; Returns: undefined }
      shop_catalog: {
        Args: Record<PropertyKey, never>
        Returns: {
          item_id: string
          kind: string
          look: Json
          name: string
          price: number
          sort: number
        }[]
      }
      shop_prices: {
        Args: Record<PropertyKey, never>
        Returns: {
          item_id: string
          price: number
        }[]
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type PublicSchema = Database["public"]

/** A row of a table or view. */
export type Tables<Name extends keyof (PublicSchema["Tables"] & PublicSchema["Views"])> =
  (PublicSchema["Tables"] & PublicSchema["Views"])[Name] extends { Row: infer R } ? R : never

/** What inserting into a table takes. */
export type TablesInsert<Name extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][Name]["Insert"]
