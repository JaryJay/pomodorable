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
          started_at: string | null
          synced_at: string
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
          started_at?: string | null
          synced_at?: string
          task_id?: number | null
          task_name?: string | null
          user_id?: string
        }
        Update: {
          completed_at?: string
          duration_ms?: number
          id?: string
          overtime_ms?: number
          started_at?: string | null
          synced_at?: string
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
          user_id: string
        }
        ComputedFields: never
        Insert: {
          item_id: string
          price: number
          purchased_at?: string
          user_id?: string
        }
        Update: {
          item_id?: string
          price?: number
          purchased_at?: string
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
      settings: {
        Row: {
          data: NonNullable<Json>
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          data?: NonNullable<Json>
          updated_at?: string
          user_id?: string
        }
        Update: {
          data?: NonNullable<Json>
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      shop_items: {
        Row: {
          id: string
          price: number
        }
        ComputedFields: never
        Insert: {
          id: string
          price: number
        }
        Update: {
          id?: string
          price?: number
        }
        Relationships: []
      }
      tasks: {
        Row: {
          calendar_event_id: string | null
          calendar_event_name: string | null
          calendar_event_url: string | null
          completed_pomodoros: number
          deleted_at: string | null
          description: string
          done: boolean
          estimated_pomodoros: number | null
          id: number
          name: string
          position: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          calendar_event_id?: string | null
          calendar_event_name?: string | null
          calendar_event_url?: string | null
          completed_pomodoros?: number
          deleted_at?: string | null
          description?: string
          done?: boolean
          estimated_pomodoros?: number | null
          id: number
          name: string
          position?: number
          updated_at?: string
          user_id?: string
        }
        Update: {
          calendar_event_id?: string | null
          calendar_event_name?: string | null
          calendar_event_url?: string | null
          completed_pomodoros?: number
          deleted_at?: string | null
          description?: string
          done?: boolean
          estimated_pomodoros?: number | null
          id?: number
          name?: string
          position?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      timer_state: {
        Row: {
          data: NonNullable<Json>
          device_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          data: NonNullable<Json>
          device_id: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          data?: NonNullable<Json>
          device_id?: string
          updated_at?: string
          user_id?: string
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
