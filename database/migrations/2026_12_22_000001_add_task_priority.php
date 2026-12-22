<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        foreach (['cards', 'card_templates'] as $name) {
            Schema::table($name, function (Blueprint $table): void {
                $table->string('priority', 6)->nullable();
            });
        }
    }
};
